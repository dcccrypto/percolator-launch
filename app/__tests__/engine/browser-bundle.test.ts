// @vitest-environment node
/**
 * Browser-bundle guard for the Lean pages.
 *
 * (1) The client bundle built from the SDK entry must not reach a Node built-in (node:crypto, fs, path ...): a bundle that does
 *     fails in the browser at import time.
 * (2) The vendored companion clients call Buffer.readBigUInt64LE / writeBigUInt64LE (217 calls in the SDK, see the SDK's
 *     browser-safety test). Next's own browser Buffer polyfill (next/dist/compiled/buffer) has no BigInt accessors, and a free
 *     `Buffer` in client code is bound to it, so the app must route that polyfill to the `buffer` package (>= 6) in next.config.ts.
 *     The bundle is built with the app's own alias table (turbopack.resolveAlias) and executed with the Buffer that table selects.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { build } from "vite";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
// next.config reads the engine at load: this suite is the Lean-engine build
vi.hoisted(() => { process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = "lean"; });
import nextConfig from "../../next.config";

const APP = path.resolve(__dirname, "../..");
const req = createRequire(path.join(APP, "package.json"));
const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

type Alias = string | { browser?: string } | undefined;
const aliases = ((nextConfig as { turbopack?: { resolveAlias?: Record<string, Alias> } }).turbopack?.resolveAlias) ?? {};
/** the module the browser bundle gets for `request` under the app's turbopack alias table (undefined = no alias) */
function aliased(request: string): string | undefined {
  const a = aliases[request];
  const target = typeof a === "string" ? a : a?.browser;
  if (!target) return undefined;
  if (target.startsWith(".")) return path.resolve(APP, target);
  return req.resolve(NODE_BUILTINS.has(target) ? `${target}/` : target); // "buffer/" = the npm package, not the Node built-in of the same name
}

let code = "";
const builtinHits: string[] = [];
let ns: any;
let BufferImpl: BufferConstructor;
let module_exports: any;

beforeAll(async () => {
  const out = await build({
    configFile: false, root: APP, logLevel: "silent", clearScreen: false,
    plugins: [{
      name: "record-node-builtins", enforce: "pre",
      resolveId(source: string, importer?: string) {
        const t = aliased(source); // the app's alias table first (it maps `buffer` to the npm package), then the built-in check
        if (t) return { id: t };
        // next/dist/** is Next's own server-side tooling, which Next itself does not ship to the browser (a plain bundler cannot know that): not ours to judge
        if (NODE_BUILTINS.has(source)) { if (!/\/next\/dist\//.test(importer ?? "")) builtinHits.push(`${source} <- ${importer ? path.relative(APP, importer) : "?"}`); return { id: `\0empty:${source}`, moduleSideEffects: false }; }
        return null;
      },
      load(id: string) { return id.startsWith("\0empty:") ? "export default {};" : null; },
    }],
    resolve: { alias: { "@": APP }, conditions: ["browser", "import", "module", "default"], mainFields: ["browser", "module", "main"] },
    define: { "process.env.NODE_ENV": JSON.stringify("production"), global: "globalThis" },
    build: { write: false, minify: false, target: "es2022", lib: { entry: path.join(APP, "__tests__/engine/bundle-entry.ts"), formats: ["cjs"], fileName: "b" }, rolldownOptions: { output: { codeSplitting: false } } },
  });
  const o = (Array.isArray(out) ? out[0] : out) as { output: { type: string; code?: string }[] };
  code = o.output.filter((c) => c.type === "chunk").map((c) => c.code).join("\n");
  // Execute the bundle the way the browser would: the only Buffer in scope is the one the app's config selects for Next's polyfill.
  BufferImpl = (req(aliased("next/dist/compiled/buffer") ?? "next/dist/compiled/buffer") as { Buffer: BufferConstructor }).Buffer;
  const module_ = { exports: {} as any };
  new Function("module", "exports", "Buffer", "require", code)(module_, module_.exports, BufferImpl, (m: string) => { throw new Error(`bundle requires ${m}`); });
  module_exports = module_.exports;
  ns = module_.exports.lean;
}, 120_000);

describe("browser bundle of @percolator/lean", () => {
  it("reaches no Node built-in (crypto, fs, path, os, stream ...)", () => {
    expect(builtinHits).toEqual([]);
    expect(code).not.toMatch(/require\(["'](?:node:)?(?:crypto|fs|path|os|stream|child_process)["']\)/);
  });
  it("the app routes Next's Buffer polyfill to the buffer package >= 6", () => {
    expect(aliased("next/dist/compiled/buffer")).toBe(req.resolve("buffer/"));
    expect(Number(req("buffer/package.json").version.split(".")[0])).toBeGreaterThanOrEqual(6);
  });
  it("the Buffer the browser gets has the BigInt accessors the vendored clients call", () => {
    const B = (req(aliased("next/dist/compiled/buffer") ?? "next/dist/compiled/buffer") as { Buffer: BufferConstructor }).Buffer;
    const b = B.alloc(16);
    expect(typeof b.readBigUInt64LE).toBe("function");
    expect(typeof b.writeBigUInt64LE).toBe("function");
    b.writeBigUInt64LE(0x0102030405060708n, 8);
    expect(b.readBigUInt64LE(8)).toBe(0x0102030405060708n);
  });
  it("the app's own engine / add-on modules are in the bundle (token launch plans, RC + FeedRelay views, errors, deployment, LeanAdapter)", () => {
    const m = module_exports;
    for (const k of ["plans", "rc", "funding", "errors", "deployment"]) expect(typeof m[k], k).toBe("object");
    expect(typeof m.plans.tokenLaunchEnv).toBe("function");
    expect(typeof m.rc.planRcExit).toBe("function");
    expect(typeof m.LeanAdapter).toBe("function");
  });
  it("vendored companion builders and readers run in the bundle on that Buffer (writeBigUInt64LE / readBigUInt64LE)", () => {
    const L = ns.companions.launcher, F = ns.companions.pushFeed;
    const k = (n: number) => new ns.companions.launcher.PYTH_PUSH_PROGRAM.constructor(new Uint8Array(32).fill(n));
    const ix = L.launchMarket(k(1), {
      cfg: k(2), record: k(3), creator: k(4), percolator: k(5), dex: k(6), market: k(7), mint: k(8), oracleAuth: k(9), splitPda: k(10), bump: 1, bufBump: 2,
      oracleCfg: k(11), oracleBump: 3, oracleClass: 1,
      params: { imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 50n, maxOi: 10n ** 10n, maxStaleness: 600n, minMm: 1000n },
    });
    expect(ix.data.readBigUInt64LE(48)).toBe(10n ** 10n); // maxOi, the sixth u64 from byte 8; // written by the bundled builder, read by the polyfill
    const feed = BufferImpl.alloc(F.FEED_SIZE); feed.writeUInt32LE(0x32524650, 0); feed.writeUInt32LE(0x41444650, 32); feed.writeBigUInt64LE(777n, 8); // the PushFeed account of the token markets
    expect(F.parseFeed(feed).price).toBe(777n); // read by the bundled client
  });
});

describe("scripts/check-bundle-buffer.mjs (post-build guard)", () => {
  it("flags a chunk that defines a Buffer polyfill without readBigUInt64LE and accepts one with it", async () => {
    const { polyfillsWithoutBigInt } = await import("../../scripts/check-bundle-buffer.mjs");
    const next = "a.prototype.readUInt16LE=function(t){};a.prototype.readUInt32LE=function(t){}";
    const pkg = `${next};a.prototype.readBigUInt64LE=K(function(t){})`;
    expect(polyfillsWithoutBigInt([["next.js", next], ["pkg.js", pkg], ["other.js", "console.log(1)"]])).toEqual(["next.js"]);
  });
});
