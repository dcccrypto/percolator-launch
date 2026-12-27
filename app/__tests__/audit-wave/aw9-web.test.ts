// @vitest-environment node
/** aw9-web-1226: one address stalled token search and launches for everybody; seven routes of the earlier app still paid or signed with the server's keys on the new build. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";
import { DEX_PARTS, dexFetch, resetDexQuota } from "@/lib/feeds/dex-quota";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { registerFeed, resetRegistrar } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";
import { Chain, key, NOW, World } from "../feeds/world";

let w: World, c: Chain;
beforeEach(() => { resetCollectCache(); resetFeedLog(); resetRegistrar(); resetDexQuota(); w = new World(); c = new Chain(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const cfg = RULES.devnet;
const ask = (mint: string, ip: string, quote = true) => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, cfg, now: () => NOW }, mint, ip, quote);

describe("the token service's allowance", () => {
  it("one address that searches without end stops only itself", async () => {
    for (let i = 0; i < 250; i++) w.add({ symbol: `JUNK${i}` });
    const mine = w.add({ symbol: "ALICE" }).mint;
    let refused = 0;
    for (let i = 0; i < 25; i++) refused += await searchTokens(`unk${i}`, cfg, w.fetch, NOW, "203.0.113.50").then((r) => r.filter((x) => x.check.later).length, () => 1); // no word of its own left, or no look at the pools
    expect(refused).toBeGreaterThan(0); // it did use up its own part
    const [hers] = await searchTokens("alice", cfg, w.fetch, NOW, "198.51.100.9");
    expect(hers).toMatchObject({ mint: mine, check: { status: "ok" } }); expect(hers!.check.later).toBeUndefined();
  });
  it("a person who searches a dozen times in a minute gets every answer (aw13-app-1227)", async () => {
    for (let n = 0; n < 12; n++) for (let i = 0; i < 10; i++) w.add({ symbol: `N${String.fromCharCode(65 + n)}${i}` });
    for (let n = 0; n < 12; n++) { const got = await searchTokens(`n${String.fromCharCode(97 + n)}`, cfg, w.fetch, NOW, "203.0.113.50"); expect(got.length).toBeGreaterThan(4); expect(got.filter((x) => x.check.later)).toEqual([]); }
  });
  it("asking for a quote is free: a stranger's quotes stop neither other people's quotes nor a launch whose rent is paid", async () => {
    const asked = await Promise.allSettled(Array.from({ length: 93 }, () => ask(w.add().mint, "203.0.113.50")));
    expect(asked.filter((x) => x.status === "fulfilled").length).toBe(DEX_PARTS.asked.caller);
    expect((await ask(w.add().mint, "198.51.100.9")).status).toBe("unfunded");
    // a dozen addresses with a script leave the first quotes of others; with many more the part is used up, and the paid launch still goes through
    const flood = async (n: number) => { for (let i = 0; i < n; i++) await Promise.allSettled(Array.from({ length: 20 }, () => ask(w.add().mint, `203.0.${113 + n}.${100 + i}`))); };
    await flood(12); expect((await ask(w.add().mint, "198.51.100.11")).status).toBe("unfunded");
    await flood(40); await expect(ask(w.add().mint, "198.51.100.10")).rejects.toThrow(/busy/);
    const { mint } = w.add(); c.fund(mint); expect((await ask(mint, "198.51.100.9", false)).status).toBe("created");
  });
  it("a launch without the rent is a question like a quote: saying it is no quote opens nothing", async () => {
    await Promise.allSettled(Array.from({ length: 40 }, () => ask(w.add().mint, "203.0.113.50", false)));
    expect(w.requests.filter((r) => r.url.includes("dexscreener"))).toHaveLength(DEX_PARTS.asked.caller);
    // and it takes them from what quotes have, never from what is kept for launches whose rent is paid
    expect(new Set((globalThis as { __dexSent?: { share: string }[] }).__dexSent!.map((x) => x.share).filter((x) => !x.startsWith("mint:")))).toEqual(new Set(["asked"]));
  });
  it("the parts leave something for paid launches, and callers without an address are not one caller", async () => {
    expect(DEX_PARTS.other.all + DEX_PARTS.asked.all).toBeLessThanOrEqual(240);
    const f = vi.fn(async () => new Response("[]")) as unknown as typeof fetch;
    const got = await Promise.allSettled(Array.from({ length: 200 }, () => dexFetch("https://x.test", undefined, f, "other", "unknown")));
    expect(got.filter((x) => x.status === "fulfilled")).toHaveLength(DEX_PARTS.other.many); // they are nobody's first: what is kept for those stays
    await expect(collectFacts([key()], w.fetch, [], true, { who: "a" })).resolves.toMatchObject([{ busy: false }]);
    expect((await Promise.allSettled(Array.from({ length: 200 }, () => dexFetch("https://x.test", undefined, f)))).filter((x) => x.status === "fulfilled")).toHaveLength(DEX_PARTS.other.all - DEX_PARTS.other.many - 1); // the server's own
  });
});

describe("routes that pay or sign with a key of the server", () => {
  const API = join(process.cwd(), "app/api"), OLD = ["auto-fund", "devnet-airdrop", "devnet-pre-fund", "faucet", "playground/faucet", "playground/keeper-cosign", "playground/keeper-register"];
  const routes = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? routes(join(d, n)) : n === "route.ts" ? [join(d, n)] : []));
  it.each(OLD)("/api/%s is not there on the new build, whatever is asked", async (r) => {
    vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", "lean"); vi.stubEnv("DEVNET_MINT_AUTHORITY_KEYPAIR", JSON.stringify([...c.admin.secretKey]));
    const net = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network here"));
    const m = (await import(/* @vite-ignore */ `../../app/api/${r}/route.ts`)) as Record<string, ((q: NextRequest) => Promise<Response>) | undefined>;
    for (const k of ["GET", "POST"] as const) {
      if (!m[k]) continue;
      const res = await m[k]!(new NextRequest(`http://app.test/api/${r}`, { method: k, ...(k === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: key(), type: "usdc" }) } : {}) }));
      expect([r, k, res.status]).toEqual([r, k, 404]);
    }
    expect(net).not.toHaveBeenCalled();
  });
  it("no other old route has a server key: a new one has to be closed here or to be the app's own", () => {
    const keys = routes(API).filter((p) => /getDevnetMintSigner|getSolFaucetSigner|KEYPAIR|Keypair\.from|playground-keeper-signer|readAdmin/.test(readFileSync(p, "utf8"))).map((p) => p.slice(API.length + 1, -"/route.ts".length)).filter((r) => !r.startsWith("lean/"));
    expect(keys.sort()).toEqual([...OLD].sort());
    for (const r of OLD) { const s = readFileSync(join(API, r, "route.ts"), "utf8"); expect(existsSync(join(API, r, "route.ts"))).toBe(true); expect((s.match(/export async function (GET|POST)/g) ?? []).length).toBe((s.match(/const gone = goneHere\(\);\n {2}if \(gone\) return gone;/g) ?? []).length); }
  });
});
