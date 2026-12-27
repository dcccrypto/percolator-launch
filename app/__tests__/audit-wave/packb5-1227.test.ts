// @vitest-environment node
/** Pack B, round 5, 1 (27 Dec): a good feed that runs is not refused because an outside service fails. Its price is of this second: old prices of the pools were held against it, so a token that had moved read as a wrong price for 5 minutes. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Chain, HOUR, NOW, World } from "../feeds/world";
import { resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, registerFeed, resetRegistrar } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); resetCollectCache(); resetFeedLog(); resetRegistrar(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
it.each([["well", 0.06, 0], ["500", 0.06, 0], ["500", 0.04, 0], ["500", 0.06, 60], ["500 for 90 s", 0.06, 0], ["500 for 90 s", 0.06, 60]] as const)("DexScreener %s, the token moves by %s (back after %s s)", async (how, move, back) => {
  const w = new World(), c = new Chain(); c.now = () => Date.now(); let off = false;
  const f = (async (u: string, i?: RequestInit) => (off && String(u).includes("dexscreener") ? new Response("no", { status: 500 }) : w.fetch(u, i))) as typeof fetch;
  const ask = (m: string, ip: string, quote: boolean) => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: f, cfg: RULES.devnet, now: () => Date.now() }, m, ip, quote).then((r) => r.status as string + ("reasons" in r ? ` (${r.reasons[0]!.slice(0, 45)})` : ""), (e: Error) => "threw " + e.message);
  const t = w.add({ pools: [{ dex: "rc", liq: 60_000 }, { dex: "r4", liq: 50_000 }] }); c.fund(t.mint); await ask(t.mint, "9.9.9.9", false);
  const at = (usd: number) => { const d = c.accounts.get(deriveFeedKey(c.admin, c.set, t.mint).publicKey.toBase58())!.data; d.writeBigUInt64LE(BigInt(c.slot - 5), 24); d.writeBigUInt64LE(BigInt(Math.round(usd * 10 ** -d.readInt8(38))), 512); d.writeBigUInt64LE(700_000_000n, 528);
    for (const p of w.pairs.get(t.mint) as { priceUsd: string; priceNative: string }[]) { p.priceUsd = String(usd); p.priceNative = String(usd / 100); } };
  const T = NOW + HOUR; vi.setSystemTime(T); at(0.01); await ask(t.mint, "8.8.8.7", true); vi.setSystemTime(T + 300_000); const T0 = T + 300_000; const said: string[] = [`0s ${await ask(t.mint, "8.8.8.8", true)}`]; let no = 0;
  for (let s = 20; s <= 600; s += 20) { vi.setSystemTime(T0 + s * 1000); off = how === "500" || (how === "500 for 90 s" && s <= 90); at(back && s > back ? 0.01 : 0.01 * (1 + move)); const r = await ask(t.mint, `198.51.100.${s / 20}`, false); if (r !== "ready") { no++; } if (said.at(-1)!.replace(/^\d+s /, "") !== r) said.push(`${s}s ${r}`); }
  expect(said).toEqual(["0s ready"]); expect(no).toBe(0);
}, 60_000);
it("DexScreener well, and the token moves between two looks: the older look refuses nothing", async () => {
  const w = new World(), c = new Chain(); c.now = () => Date.now(); const ask = (m: string, ip: string, quote: boolean) => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, cfg: RULES.devnet, now: () => Date.now() }, m, ip, quote);
  const t = w.add({ pools: [{ dex: "rc", liq: 60_000 }, { dex: "r4", liq: 50_000 }] }); c.fund(t.mint); await ask(t.mint, "9.9.9.9", false);
  const at = (usd: number, pools: boolean) => { const d = c.accounts.get(deriveFeedKey(c.admin, c.set, t.mint).publicKey.toBase58())!.data; d.writeBigUInt64LE(BigInt(c.slot - 5), 24); d.writeBigUInt64LE(BigInt(Math.round(usd * 10 ** -d.readInt8(38))), 512); d.writeBigUInt64LE(700_000_000n, 528); if (pools) for (const p of w.pairs.get(t.mint) as { priceUsd: string; priceNative: string }[]) { p.priceUsd = String(usd); p.priceNative = String(usd / 100); } };
  vi.setSystemTime(NOW + HOUR); at(0.01, true); expect((await ask(t.mint, "8.8.8.8", true)).status).toBe("ready");
  vi.setSystemTime(NOW + HOUR + 20_000); at(0.0107, true); expect((await ask(t.mint, "8.8.8.9", false)).status).toBe("ready");
  // the feed alone is off: that is refused, at once and while the service is down
  vi.setSystemTime(NOW + HOUR + 40_000); at(0.012, false); expect((await ask(t.mint, "8.8.8.10", false)).status).toBe("refused");
});
