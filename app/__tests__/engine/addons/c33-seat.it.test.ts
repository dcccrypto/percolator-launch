// @vitest-environment node
/**
 * What controller c33 changed for a seat, on the REAL programs and through the app's own plans: money goes out while the pool closes the seat, a close goes in parts when the pool has little,
 * writing a key takes an asked close back, and nobody is paid a gain before the others' losses are booked. Runs like way-out-walk.it.test.ts (LEAN_SDK, LEAN_ELF_DIR, ...).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { companions, startWindDown } from "@percolator/lean";
import { planOf, planAskClose, planEnter, planLeave, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView, seatAfter } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { waysHere } from "@/lib/engine/addons/seat/way-out";
import { PART_CLOSED, closeSaid } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown, type RealWorld } from "./real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
async function world() {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me }, seat = async () => (await po.readSeat(s.conn, pool, me))!;
  const go = async (plan: Promise<{ instructions: unknown[]; signers: unknown[] }>) => { const p = await plan; const r = deliver(s.w, [s.wallet])(p.instructions, p.signers) as any; if (!r.ok) throw new Error(`refused ${r.code}`); invalidateReads(); return p as any; };
  const view = async () => (await readSeatView(s.ctx, pool, me))!, ways = async () => waysHere(await view(), { address: s.x.market, coreState: s.w.market(s.x.market) }, null);
  const poolHas = (v: bigint) => { const d = s.w.data(pool.lpPortfolio); d.writeBigUInt64LE(v, 104); s.w.setData(pool.lpPortfolio, pool.percolator, d); };
  /** the pool lost a lot: anybody may have it close the winners */
  const mark = (portfolio: PublicKey) => { const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b); s.w.tick(s.x, PRICE); s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio })]).must(); };
  const later = (slots: bigint, price = PRICE) => { for (let i = 0n; i < slots; i += 5n) s.w.tick(s.x, price, 5n); invalidateReads(); };
  return { ...s, pool, me, base, seat, go, view, ways, poolHas, mark, later };
}
const rivalOf = async (s: RealWorld, money: bigint, qty: bigint, buys: boolean) => { const wallet = Keypair.generate(); s.w.fund(wallet.publicKey); return { wallet, portfolio: await sitDown({ ...s, wallet }, money, qty, buys) }; };
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("a seat on controller c33", { timeout: 60_000 }, () => {
  it("while the pool closes it: what is free goes out, and the owner asks for all of it beside that", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U / 10n); t.mark(account); expect(await t.seat()).toMatchObject({ forced: true, askQty: 0n });
    expect((await t.ways()).steps).toEqual(["all", "part"]); const out = await t.go(planLeave(t.base)); expect(out.amount).toBeGreaterThan(400n * U); expect(out.closes).toBe(false);
    await t.go(planAskClose(t.base)); expect(await t.seat()).toMatchObject({ forced: true, askQty: po.ALL }); expect((await t.ways()).steps).toEqual(["part"]);
    t.later(20n); await t.go(planSettleClose(t.base)); expect(heldOf(await t.view())).toBe(0n); await t.go(planLeave(t.base)); expect(t.w.exists(po.deriveSeat(t.pool.program, t.pool.cfg, t.me)[0])).toBe(false);
  });
  it("a pool with little money closes a part: it is said so, the rest stays asked for, and goes later", async () => {
    const t = await world(); await sitDown(t, 500n * U, U); await rivalOf(t, 500n * U, (U * 9n) / 10n, false); const full = t.w.portfolio(t.pool.lpPortfolio).capital as bigint; t.poolHas(3n * U);
    await t.go(planAskClose(t.base)); t.later(20n); const had = heldOf(await t.view()); await t.go(planSettleClose(t.base));
    const now = await seatAfter(t.ctx, t.pool, t.me, ""); expect(now.held).toBeGreaterThan(0n); expect(now.held).toBeLessThan(had); expect(now.asked).toBe(true); expect(closeSaid(had, now)).toEqual({ bad: false, text: PART_CLOSED });
    t.poolHas(full); t.later(5n); await t.go(planSettleClose(t.base)); expect(await seatAfter(t.ctx, t.pool, t.me, "")).toEqual({ held: 0n, asked: false });
  });
  it("a deposit does not take an asked close back, although this browser's key has run out; removing a device does", async () => {
    const t = await world(); await sitDown(t, 500n * U, U / 10n); const key = Keypair.generate().publicKey; await t.go(planEnter({ ...t.base, key, amount: 0n })); await t.go(planAskClose(t.base)); expect((await t.seat()).asked).toBe(true);
    const next = Keypair.generate().publicKey, src = t.w.tokenAccount(t.me, 50n * U); vi.spyOn(t.ctx.lean, "quoteTokenAccount" as never).mockResolvedValue(src as never);
    await t.go(planEnter({ ...t.base, key: next, amount: 50n * U })); let s = await t.seat(); expect(s.asked).toBe(true); expect(s.keys.some((k) => k.key.equals(next))).toBe(false);
    await expect(planEnter({ ...t.base, key: next, amount: 0n })).rejects.toThrow("A close is already asked for here. Wait for it. If you asked for it, you can cancel it after about 30 seconds.");
    await t.go(planRemoveKey({ ...t.base, key })); s = await t.seat(); expect(s).toMatchObject({ asked: false, keys: [] }); expect((await t.ways()).steps[0]).toBe("close");
  });
  for (const ending of [false, true]) it(`a gain that another trader owes, in a market that nobody looks after${ending ? " and that is ending" : ""}: withdrawing books their loss and brings all of it`, async () => {
    const t = await world(), money = 500n * U; await sitDown(t, money, U); await rivalOf(t, 500n * U, (U * 95n) / 100n, false); const up = (PRICE * 104n) / 100n;
    for (let p = PRICE; p < up; p += PRICE / 200n) t.w.tick(t.x, p, 3n); for (let i = 0; i < 8; i++) t.w.tick(t.x, up, 5n);
    const worth = (await t.view()).account.equity; expect(worth).toBeGreaterThan(money + 2n * U);
    if (ending) { t.w.warp((t.w.market(t.x.market).maxStaleness as bigint) + 10n); t.w.send([startWindDown(t.pool.percolator, { market: t.x.market })]).must(); invalidateReads(); await t.go(planOf.clear(t.base)); }
    else { t.desk.price = up; await t.go(planAskClose(t.base)); t.later(20n, up); await t.go(planSettleClose(t.base)); }
    expect(heldOf(await t.view())).toBe(0n); let got = 0n;
    for (let i = 0; i < 3 && t.w.exists(po.deriveSeat(t.pool.program, t.pool.cfg, t.me)[0]); i++) got += (await t.go(planLeave(t.base))).amount;
    expect(t.w.exists(po.deriveSeat(t.pool.program, t.pool.cfg, t.me)[0])).toBe(false); expect(got).toBeGreaterThan(worth - U / 10n);
  });
});
