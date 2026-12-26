// @vitest-environment node
/** What lifts a new market's highest leverage, on the real programs: what the launch page says about it (explain.ts stepsUp) is held to them. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions, parsePortfolio } from "@percolator/lean";
import { launchDials, leverageFor, stepsUp } from "@/lib/engine/addons/token-launch/explain";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld, sitDown } from "./real-world";

const { riskController: RC } = companions, PRICE = 100n * U;
/** where the program keeps the dials that this world's own pool has otherwise (RiskController CfgOff) */
const AT = { lev: [312, 320, 328], epochSlots: 336 };
async function world(money: bigint) {
  const s = await realWorld("user", PRICE, money), { w, x } = s, dials = launchDials(), raw = w.data(x.keys.cfg) as Buffer;
  dials.lev.forEach((l, i) => raw.writeBigUInt64LE(l, AT.lev[i]!)); raw.writeBigUInt64LE(dials.epochSlots, AT.epochSlots); w.setData(x.keys.cfg, w.addons.riskController, raw);
  const cfg = () => RC.parseRiskCfg(Buffer.from(w.data(x.keys.cfg))), pool = () => { const p = parsePortfolio(Buffer.from(w.data(x.keys.lpPortfolio))); return p.capital + p.totalLockedMm; };
  const later = (slots: bigint) => { w.warp(slots); w.post(x, PRICE); w.crank(x); invalidateReads(); };
  const touch = () => { w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]).must(); };
  const order = async (qty: bigint) => { const wallet = Keypair.generate(); w.fund(wallet.publicKey); await sitDown({ ...s, wallet }, 500n * U, qty); };
  /** the pool's money as the program reads it, set by hand: how it was lost does not matter to the rule */
  const poolIs = (to: bigint) => {
    const d = Buffer.from(w.data(x.keys.lpPortfolio)), now = Buffer.alloc(8); now.writeBigUInt64LE(parsePortfolio(d).capital);
    const at = d.indexOf(now); expect(at).toBeGreaterThan(0); d.writeBigUInt64LE(to, at); expect(parsePortfolio(d).capital).toBe(to); w.setData(x.keys.lpPortfolio, w.programs.percolator, d);
  };
  return { lever: () => cfg().ceilX100, pool, poolIs, later, touch, order };
}
afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("the leverage of a new market", () => {
  const dials = launchDials();
  it.each([[20_000n, [300n, 400n, 500n]], [5_000n, [300n]]] as const)("$%s: opens at 2x, every trade adds one step, and it stops where the page says", async (dollars, rise) => {
    const t = await world(dollars * U); expect(t.lever()).toBe(200n);
    expect(stepsUp(dollars * U, dials)).toBe(rise.length); expect(leverageFor(dollars * U, dials)).toBe(rise[rise.length - 1]);
    for (const x of rise) { t.later(dials.epochSlots); await t.order(U); expect(t.lever()).toBe(x); }
    t.later(dials.epochSlots); await t.order(U); expect(t.lever()).toBe(rise[rise.length - 1]);
  }, 60_000);
  it("without a trade the keeper's touch adds the same step, and never two within one wait", async () => {
    const t = await world(20_000n * U); t.later(dials.epochSlots); t.touch(); expect(t.lever()).toBe(300n);
    t.later(2n); t.touch(); expect(t.lever()).toBe(300n); t.later(dials.epochSlots); t.touch(); expect(t.lever()).toBe(400n);
  }, 60_000);
  it("under $5,000 it stays at 2x; when the liquidity falls under a step the leverage falls at once", async () => {
    const small = await world(4_000n * U); small.later(dials.epochSlots); small.touch(); expect(small.lever()).toBe(200n); expect(stepsUp(4_000n * U, dials)).toBe(0);
    const t = await world(20_000n * U); for (let i = 0; i < 3; i++) { t.later(dials.epochSlots); t.touch(); } expect(t.lever()).toBe(500n);
    t.later(2n); t.poolIs(19_000n * U); t.touch(); expect(t.lever()).toBe(300n); t.later(2n); t.poolIs(4_900n * U); t.touch(); expect(t.lever()).toBe(200n);
  }, 60_000);
});
