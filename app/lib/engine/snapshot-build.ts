/**
 * Server side of the cold-start snapshot (lib/engine/snapshot.ts): run the Lean app's first reads once, with a recording fetch, and return what the RPC answered.
 * The reads are the app's own code (adapter + add-on context + readMarketItems for a visitor with no wallet), so the keys match what a page asks for.
 * Nothing in here takes a parameter from the request: the call set is fixed, so the route cannot be used to run arbitrary RPC calls.
 */
import type { Connection } from "@solana/web3.js";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { readMarketItems, listIncomplete } from "./addons/views/read";
import { recordingFetch, replayFetch, MAX_SNAPSHOT_BYTES, type Snapshot, type SnapshotPage } from "./snapshot";
import { aheadFetch, mergeAccountReads, retryRefusedReads } from "./snapshot-fetch";
import { dropReads, invalidateReads, ownReads } from "./poll";
import { resetRentCache } from "./rent";
import { marketHeads } from "./market-heads";
import { histories } from "./early-bars";
import type { AddonsContext } from "./addons/context";

/** what a page reads on top of the market list, with no wallet: the page's own functions, so the keys match. A read that fails is left out (the page asks for it itself). */
const PAGE_READS: Record<SnapshotPage, (ctx: AddonsContext) => Promise<unknown>> = {
  create: async (ctx) => {
    if (!ctx.dep.launcher) return;
    return (await import("./addons/token-launch")).tokenLaunchEnv(ctx).catch(() => {});
  },
};

/** `connect` builds the server's Connection with the given transport wrapper (lib/server-rpc getServerConnection), `manifest` = the deployment manifest json */
export async function buildSnapshot(a: { connect: (wrap: (f: typeof fetch) => typeof fetch) => Connection; manifest: unknown; page?: SnapshotPage | null; now?: () => number; /** no waiting for a busy RPC after this time (Date.now()) */ deadline?: number; /** the list of price feeds; a file without it still serves the other markets */ feeds?: () => Promise<Record<string, unknown> | null>; /** a complete file made a moment ago (any page): what it holds is not asked again */ base?: Snapshot | null; /** the reads of the last file: started at once (aheadFetch) */ ahead?: readonly string[]; /** told how long each part took (ms since the start) */ took?: (part: string, ms: number) => void }): Promise<Snapshot> {
  const start = (a.now ?? Date.now)(), at = Math.min(start, a.base?.at ?? start); // the oldest read in the file, so that its age is never understated
  const entries: Record<string, unknown> = {};
  // the scans are shared in memory for a minute (sharedRead): on a server that built a file before, they would not be asked again, so they would be missing from this one
  invalidateReads();
  resetRentCache(); // the same for rent sizes: only the first file had them, and every visitor of /create then asked for them
  let lost = 0, ahead: ReturnType<typeof aheadFetch> | undefined;
  const tell = (part: string) => a.took?.(part, (a.now ?? Date.now)() - start);
  const reading = a.feeds?.().catch(() => null); // beside the reads that start ahead
  const connected = a.connect((f) => {
    const asked = retryRefusedReads(f, a.deadline ?? Infinity);
    const counted = (async (i: RequestInfo | URL, init?: RequestInit) => { try { const res = await asked(i, init); if (!res.ok) lost++; return res; } catch (e) { lost++; throw e; } }) as typeof fetch;
    ahead = aheadFetch(mergeAccountReads(counted), mergeAccountReads(asked));
    return recordingFetch(replayFetch(ahead.fetch, async () => a.base ?? null, () => !!a.base), entries);
  });
  ahead?.start(connected.rpcEndpoint, (a.ahead ?? []).filter((k) => a.base?.entries[k] === undefined));
  const feeds = await reading ?? null, conn = ownReads(connected, feeds);
  try {
  tell("feeds");
  const adapter = await createEngineAdapter(conn, a.manifest);
  await adapter.info(); // the mint read the page makes first
  tell("mint");
  const add = await createAddonsContext(conn, adapter, a.manifest);
  // a read that swallowed a failure (a 429 on one scan) would leave holes in the file: such a snapshot is not published, the page does its own reads
  const items = add ? await readMarketItems(add.ctx, null) : null;
  if (items && listIncomplete(items)) throw new Error("incomplete read");
  tell("markets");
  if (add && a.page) await PAGE_READS[a.page](add.ctx);
  let heads: Pick<Snapshot, "heads" | "first" | "more" | "rows" | "home" | "hist"> = {};
  try { if (items && add) heads = marketHeads(items, !!add.caps?.tokenMarkets); } catch { /* a page without them shows its frame empty for a moment longer */ }
  // apart from names and prices: what goes wrong here takes the bars of the first picture away and nothing else
  try { if (items) heads = { ...heads, hist: histories(items) }; } catch (e) { console.warn("[snapshot] no histories:", e instanceof Error ? e.message : e); }
  const snap: Snapshot = { v: 1, at, entries, ...(lost ? { partial: true as const } : {}), ...(feeds ? { feeds } : {}), ...heads };
  if (JSON.stringify(snap).length > MAX_SNAPSHOT_BYTES) throw new Error("snapshot too large");
  return snap;
  } finally { dropReads(conn); } // this file's scans: without it a server keeps those of every file it ever built
}
