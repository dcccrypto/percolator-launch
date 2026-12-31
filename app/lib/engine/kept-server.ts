/**
 * The last good page file, kept for hours where every instance and restart finds it, for the moment a new one cannot be built. It is the public file of /api/lean/snapshot and nothing else.
 *
 * On Vercel it is the Runtime Cache that comes with the functions (no service to set up, no key; per region, kept across deployments): reached through the request context, the way
 * `getCache` of @vercel/functions does it, without that dependency. Anywhere else, or if the context has none, it is a file (LEAN_KEPT_DIR, else the system's temp folder).
 * A failure of either only means there is no kept copy: nothing here may fail a request.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { leanDeploymentInline, leanDeploymentUrl } from "./config";
import { parseSnapshot, type Snapshot } from "./snapshot";

/** a list older than this is not served any more */
export const KEPT_MS = 6 * 3_600_000;
/** one instance writes a key this often at most: the free plan counts writes, and a copy some minutes old is as good for this purpose */
export const KEPT_EVERY_MS = 5 * 60_000;
/** a store that does not answer must not hold a request */
const WAIT_MS = 800;

interface RuntimeCache { get(key: string): Promise<unknown>; set(key: string, value: unknown, options?: { ttl?: number; name?: string }): Promise<unknown> }
const runtimeCache = (): RuntimeCache | null => {
  const ctx = (globalThis as Record<symbol, { get?: () => { cache?: RuntimeCache } | undefined } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.();
  return ctx?.cache ?? null;
};
export const keptStore = (): "runtime-cache" | "file" => (runtimeCache() ? "runtime-cache" : "file");

/** one kept copy per page and per deployment of the programs: a list of another deployment is never served */
export const keptKey = (page: string): string => `v1|${leanDeploymentInline() ?? leanDeploymentUrl() ?? ""}|${process.env.LEAN_PUSHFEED_SET ?? ""}|${page}`;

const dir = (): string => process.env.LEAN_KEPT_DIR || join(tmpdir(), "percolator-lean-kept");
const idOf = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 32);
const pack = (snap: Snapshot): string => gzipSync(JSON.stringify(snap)).toString("base64");
const unpack = (text: unknown): Snapshot | null => (typeof text === "string" ? parseSnapshot(JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString("utf8"))) : null);
const within = <T>(p: Promise<T>): Promise<T | null> => { let t: ReturnType<typeof setTimeout>; return Promise.race([p, new Promise<null>((r) => { t = setTimeout(() => r(null), WAIT_MS); })]).finally(() => clearTimeout(t)); };

/** read at once: a file of this size on the machine's own disk, and only when no new list can be had */
const fileText = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };

export async function readKept(key: string, now: number = Date.now()): Promise<Snapshot | null> {
  try {
    const cache = runtimeCache();
    const text = cache ? await within(cache.get(`lean-kept:${idOf(key)}`)) : fileText(join(dir(), idOf(key)));
    const snap = unpack(text);
    return snap && now - snap.at < KEPT_MS ? snap : null;
  } catch { return null; }
}

const written = new Map<string, number>();
export async function writeKept(key: string, snap: Snapshot, now: number = Date.now()): Promise<void> {
  if (now - (written.get(key) ?? -Infinity) < KEPT_EVERY_MS) return;
  written.set(key, now);
  try {
    const cache = runtimeCache();
    if (cache) { await within(cache.set(`lean-kept:${idOf(key)}`, pack(snap), { ttl: KEPT_MS / 1000, name: "lean-kept" })); return; }
    await mkdir(dir(), { recursive: true });
    const to = join(dir(), idOf(key)), part = `${to}.${randomBytes(4).toString("hex")}`;
    await writeFile(part, pack(snap)); await rename(part, to); // a reader never sees half a file
  } catch { written.delete(key); }
}

/** test seam */
export function __resetKeptServerForTest(): void { written.clear(); }
