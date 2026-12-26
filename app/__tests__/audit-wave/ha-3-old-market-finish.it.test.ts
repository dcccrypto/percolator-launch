// @vitest-environment node
/**
 * The pool closes a seat on a market whose own price is too old for Core (no keeper runs), and the token's feed has a price that is not older than PUSH_LIFE. The price update and the close
 * go through in one transaction, so "Finish the close" has to send them and not say that no price has come (pack C round 2, finding 3).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions, parsePortfolio } from "@percolator/lean";
import { planSettleClose } from "@/lib/engine/addons/seat/plans";
import { NOT_IN_TIME } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const PRICE = 100n * U + 37n, po = companions.poolOrders;
afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
describe.skipIf(!SDK)("finish the pool's close where the market's own price is too old", () => {
  for (const [age, fills] of [[10n, true], [61n, true], [149n, true], [151n, false]] as const) it(`a feed price ${age} slots old ${fills ? "fills it" : "does not, and nothing is sent"}`, async () => {
    const s = await realWorld("user", PRICE), w: Any = s.w; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
    const pool = s.x.keys, acc = await sitDown(s, 500n * U, U / 10n), seat = po.deriveSeat(pool.program, pool.cfg, s.wallet.publicKey)[0];
    const held = () => parsePortfolio(w.data(acc)).legs.find((x: Any) => x.market.equals(s.x.market))?.rawBasis ?? 0n, was = held();
    const b = w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); w.setData(pool.cfg, pool.program, b); // the pool has lost: it may close a winner
    w.warp(w.market(s.x.market).maxStaleness + 200n); w.post(s.x, PRICE); expect(w.send([po.closeWinner(pool, { seat, portfolio: acc })]).ok).toBe(true);
    w.warp(age); invalidateReads();
    const plan = planSettleClose({ ctx: s.ctx, pool, wallet: s.wallet.publicKey });
    if (!fills) return expect(plan).rejects.toThrow(NOT_IN_TIME);
    const p = await plan, r = deliver(w, [s.wallet])(p.instructions, p.signers) as Any;
    expect(r.ok, String(r.code)).toBe(true); expect(held()).toBeLessThan(was);
  }, 90_000);
  /** without the price update in front, a fill away from the old price is refused (106), and at one that rose the trader would get the old price */
  it.each([["risen", 104n], ["fallen", 96n]] as const)("the token has %s since the market's price stood still", async (what, pct) => {
    const s = await realWorld("user", PRICE), w: Any = s.w; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
    const pool = s.x.keys, acc = await sitDown(s, 500n * U, U / 10n), seat = po.deriveSeat(pool.program, pool.cfg, s.wallet.publicKey)[0], now = (PRICE * pct) / 100n;
    const b = w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); w.setData(pool.cfg, pool.program, b);
    w.warp(w.market(s.x.market).maxStaleness + 200n); w.post(s.x, now); expect(w.send([po.closeWinner(pool, { seat, portfolio: acc })]).ok).toBe(true); w.warp(10n); invalidateReads();
    const market = () => w.market(s.x.market).markPrice as bigint, mark = market(), p = await planSettleClose({ ctx: s.ctx, pool, wallet: s.wallet.publicKey }), r = deliver(w, [s.wallet])(p.instructions, p.signers) as Any;
    expect(r.ok, String(r.code)).toBe(true); expect(parsePortfolio(w.data(acc)).legs.find((x: Any) => x.market.equals(s.x.market))?.rawBasis ?? 0n).toBeLessThan(U / 10n);
    if (what === "risen") expect(market()).toBeGreaterThan(mark); else expect(market()).toBeLessThan(mark);
  }, 90_000);
});
