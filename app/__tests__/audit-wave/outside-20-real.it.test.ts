// @vitest-environment node
/** percolator-lean#20 on the REAL programs: what a position pays after the last trade, over about two hours of price updates and nothing else, with this app's funding settings and with the ones every market had before. And what the app does with such an old market. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MktOff, PREM_ZERO, companions, simulateRefresh } from "@percolator/lean";
import { SDK, U, deliver, realWorld, sitDown, walletOf } from "../engine/addons/real-world";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }) }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: ${String(r.code)}`); return "sig"; } }));
import { runPlan } from "@/lib/engine/addons/context";
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { FUNDING_STAYS, costBlock } from "@/lib/engine/addons/launcher/token-costs";
import { readTokenLaunch } from "@/lib/engine/addons/token-launch/state";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { readSeat } from "@/lib/engine/addons/seat/read";
import { readMarketItems, visibleItems } from "@/lib/engine/addons/views/read";
import { invalidateReads } from "@/lib/engine/poll";
const PRICE = 100n * U, OLD = 5n << 32n;
afterEach(() => { invalidateReads(); vi.restoreAllMocks(); });
type W = Awaited<ReturnType<typeof realWorld>>;
const setTerms = (s: W, v: bigint) => { const d = s.w.data(s.x.market); d.writeBigUInt64LE(v, MktOff.fundingCfg); s.w.setData(s.x.market, s.w.programs.percolator, d); };
/** what a long of $400 pays in 30,000 slots after its own trade, atoms */
async function pays(fundingCfg: bigint) {
  const s = await realWorld("user", PRICE), { w, x } = s; setTerms(s, fundingCfg); const at = await sitDown(s, 1_000n * U, 4n * U), prem = w.market(x.market).premiumEwma as bigint;
  const worth = () => { const r = simulateRefresh(w.portfolio(at), new Map([[x.market.toBase58(), w.market(x.market)]]), w.slot); if (!r.ok) throw new Error(`${r.code}`); return r.portfolio.capital + r.portfolio.totalLockedMm + r.portfolio.legs.reduce((a, l) => a + l.posPnl, 0n); };
  /** what the list shows as funding: E6 of the price in 8 hours */
  const shown = async () => { invalidateReads(); const f = (await readMarketItems(s.ctx, null)).find((m) => m.address.equals(x.market))!.funding; return f.kind === "relay" ? f.rateE6 : null; }, atFirst = await shown();
  const from = worth(); let half = 0n; for (let i = 0; i < 600; i++) { w.tick(x, PRICE, 50n); if (i === 299) half = from - worth(); }
  return { prem: prem - PREM_ZERO, left: (w.market(x.market).premiumEwma as bigint) - PREM_ZERO, half, all: from - worth(), shown: [atFirst, await shown()] };
}
describe.skipIf(!SDK)("funding after the last trade", () => {
  it("fades with this app's settings, and goes on for good with the old ones", async () => {
    const mine = await pays(FUNDING_CFG), old = await pays(OLD), size = 400n * U; process.stderr.write(`${JSON.stringify({ mine, old }, (_, v) => (typeof v === "bigint" ? `${v}` : v))}\n`);
    expect(mine.shown).toEqual([500n, 0n]); expect(old.shown).toEqual([500n, 500n]); // the figure on the page falls with it, and at an old market it says what is still paid
    expect(mine.prem).toBeGreaterThan(0n); expect(old.prem).toBe(mine.prem);
    expect(old.left).toBe(old.prem); expect(old.all).toBeGreaterThan((old.half * 19n) / 10n); // as much in the second hour as in the first
    expect(mine.left).toBeLessThan(mine.prem / 1_000n); expect(mine.all).toBeLessThan(old.all / 2n); expect(mine.all * 10_000n).toBeLessThan(size); // under a hundredth of a percent in all
    expect(mine.all - mine.half).toBeLessThan(size / 1_000_000n + 2n); // and nothing in the second hour
  }, 240_000);
  it("an old market: in no list, no order that opens, not finished; the person in it closes and takes everything out", async () => {
    const s = await realWorld("user", PRICE), { w, x, wallet, ctx, conn } = s, po = companions.poolOrders, me = wallet.publicKey, seen = async () => { invalidateReads(); return visibleItems(await readMarketItems(ctx, me), null).find((m) => m.address.equals(x.market)); };
    await sitDown(s, 1_000n * U, 4n * U); expect(await seen()).toBeDefined(); expect((await readTokenLaunch(ctx, x.creator.publicKey, x.record)).oldTerms).toBeUndefined();
    setTerms(s, OLD); invalidateReads(); const it = (await readMarketItems(ctx, me)).find((m) => m.address.equals(x.market))!;
    expect(it.unlisted).toBe(true); expect(it.held || it.seat).toBeTruthy(); expect(costBlock(!!it.official, it.limitsInput)).toBe(FUNDING_STAYS); expect((await readTokenLaunch(ctx, x.creator.publicKey, x.record)).oldTerms).toBe(true);
    // out, by the steps that the page sends
    net.send = deliver(w, [wallet]); const press = async (step: "close" | "finish" | "take") => runPlan({ ctx, wallet: walletOf(me), sleep: async () => {} } as never, step, () => planOf[step]({ ctx, pool: x.keys, wallet: me } as never));
    vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); await press("close"); for (let i = 0; i < 6; i++) w.tick(x, PRICE, 5n); await press("finish"); for (let i = 0; i < 6; i++) w.tick(x, PRICE, 5n);
    for (let i = 0; i < 3 && (await readSeat(ctx, x.keys, me)).seat; i++) { await press("take"); w.tick(x, PRICE, 40n); }
    expect((await po.readSeat(conn, x.keys, me)) ?? null).toBeNull();
  }, 240_000);
});
