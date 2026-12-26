// @vitest-environment node
/**
 * What controller c34 changed for a seat, on the REAL programs and through the app's own plans: the owner's wish holds the money as soon as the pool's close has run out, removing a device
 * takes a wish back only while no price for it can exist, and such a wish waits while the token's price is far from the market's. Runs like way-out-walk.it.test.ts (LEAN_SDK, LEAN_ELF_DIR, ...).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { planAskClose, planDropClose, planEnter, planLeave, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { paysOut, waitsNear, waysHere } from "@/lib/engine/addons/seat/way-out";
import { PAST_LIMIT, TOO_FAR, closeSaid, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "./real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
async function world() {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me }, seat = async () => (await po.readSeat(s.conn, pool, me))!;
  const run = (ixs: unknown[], signers: unknown[] = []) => { const r = deliver(s.w, [s.wallet])(ixs as any, signers as any) as any; invalidateReads(); return r as { ok: boolean; code?: number }; };
  const go = async (plan: Promise<{ instructions: unknown[]; signers: unknown[] }>) => { const p = await plan, r = run(p.instructions, p.signers); if (!r.ok) throw new Error(`refused (${r.code})`); return p as any; };
  const view = async () => (await readSeatView(s.ctx, pool, me))!, ways = async () => waysHere(await view(), { address: s.x.market, coreState: s.w.market(s.x.market) }, s.w.slot as bigint);
  const mark = (portfolio: PublicKey) => { const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b); s.w.tick(s.x, PRICE); s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio })]).must(); };
  const later = (slots: bigint, price = PRICE) => { for (let i = 0n; i < slots; i += 5n) s.w.tick(s.x, price, 5n); invalidateReads(); };
  /** what the program itself says to a withdrawal of a little, whatever the page offers */
  const pays = async () => { const v = await seat(), dex = await s.ctx.lean.client.getDex(); return run(po.seatWithdraw(pool, { wallet: me, portfolio: v.portfolio, holds: true, dest: s.w.tokenAccount(me, 0n), mint: dex.quoteMint, vault: dex.vault, tokenProgram: TOKEN_PROGRAM_ID, amount: U })); };
  return { ...s, pool, me, base, seat, go, view, ways, mark, later, pays };
}
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("a seat on controller c34", () => {
  it("the pool's close has run out and the owner's later wish has not: the money waits for it, and the page says so as the program does", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U / 10n); t.mark(account); t.later(60n); await t.go(planAskClose(t.base));
    let s = await t.seat(); expect(s.forced).toBe(true); expect(s.ownSlot - s.askSlot).toBeGreaterThan(50n); expect(paysOut(s, t.w.slot)).toBe(true); expect((await t.ways()).steps).toContain("part"); expect(await t.pays()).toMatchObject({ ok: true });
    t.later(s.askSlot + po.PUSH_LIFE + 5n - (t.w.slot as bigint)); s = await t.seat(); expect(t.w.slot > s.askSlot + po.PUSH_LIFE && t.w.slot < s.ownSlot + po.PUSH_LIFE).toBe(true);
    expect(paysOut(s, t.w.slot)).toBe(false); expect((await t.ways()).steps).toEqual(["finish", "cancel"]); expect(await t.pays()).toMatchObject({ ok: false, code: 1042 });
    await t.go(planDropClose(t.base)); expect((await t.seat()).asked).toBe(false); expect((await t.go(planLeave(t.base))).amount).toBeGreaterThan(400n * U);
  });
  it("removing a device takes a fresh wish back; one that a price may have come for stays, near the mark, and waits while the token's price is far", async () => {
    const t = await world(); await sitDown(t, 500n * U, U / 10n); const key = Keypair.generate().publicKey; await t.go(planEnter({ ...t.base, key, amount: 0n }));
    await t.go(planAskClose({ ...t.base, worst: 1n })); t.later(20n); await t.go(planRemoveKey({ ...t.base, key })); let s = await t.seat(); expect(s).toMatchObject({ asked: true, near: true, keys: [] });
    const far = (PRICE * 85n) / 100n; t.w.warp(5n); t.w.post(t.x, far); invalidateReads(); s = await t.seat(); // the token falls, and nobody has moved the market's price yet
 const said = await t.go(planSettleClose(t.base)).then(() => "filled", (e: unknown) => whyNotFilled(e, s.near));
    expect(said).toBe(TOO_FAR); expect(heldOf(await t.view())).not.toBe(0n); expect((await t.seat()).asked).toBe(true);
    t.later(60n); await t.go(planDropClose(t.base)); await t.go(planAskClose(t.base)); expect((await t.seat()).near).toBe(false); t.later(20n); await t.go(planSettleClose(t.base)); expect(heldOf(await t.view())).toBe(0n);
  });
  it("the same with the limit that the page signs: a price past it fills nothing and ends the wish, and the page says that", async () => {
    const t = await world(); await sitDown(t, 500n * U, U / 10n); const key = Keypair.generate().publicKey; await t.go(planEnter({ ...t.base, key, amount: 0n }));
    await t.go(planAskClose(t.base)); t.later(20n); await t.go(planRemoveKey({ ...t.base, key })); const was = heldOf(await t.view()); t.w.warp(5n); t.w.post(t.x, (PRICE * 85n) / 100n); invalidateReads();
    await t.go(planSettleClose(t.base)); const now = { held: heldOf(await t.view()), asked: (await t.seat()).asked }; expect(now).toEqual({ held: was, asked: false }); expect(closeSaid(was, now)).toEqual({ bad: true, text: PAST_LIMIT });
  });
  it("the owner asked first and the pool closes the seat too: a price late enough for the wish fills all of it, before one for the pool's close exists", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U / 10n); await t.go(planAskClose(t.base)); const own = (await t.seat()).askSlot; t.later(5n); t.mark(account);
    const s = await t.seat(); expect(s).toMatchObject({ forced: true, asked: true, ownSlot: own }); expect(s.askSlot).toBeGreaterThan(own); t.w.tick(t.x, PRICE, own + po.PUSH_DELAY - (t.w.slot as bigint)); invalidateReads();
    expect(t.w.slot >= own + po.PUSH_DELAY && t.w.slot < s.askSlot + po.PUSH_DELAY, `${t.w.slot} ${own} ${s.askSlot}`).toBe(true); await t.go(planSettleClose(t.base)); expect(heldOf(await t.view())).toBe(0n);
  });
  it("and while the token's price is far from the market's, the pool's close beside the wish goes all the same, at most a tenth from the market's price (c38)", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U / 10n); await t.go(planAskClose(t.base)); const own = (await t.seat()).askSlot; t.later(5n); t.mark(account); const s = await t.seat();
    t.w.warp(own + po.PUSH_DELAY - (t.w.slot as bigint)); t.w.post(t.x, (PRICE * 85n) / 100n); invalidateReads(); expect(t.w.slot).toBeLessThan(s.askSlot + po.PUSH_DELAY);
    expect(waitsNear(s, t.w.slot as bigint)).toBe(false); await t.go(planSettleClose(t.base)); expect(heldOf(await t.view())).toBe(0n); expect((await t.seat()).asked).toBe(false);
    // the wish alone, when the time of the pool's close is over, waits near the mark again
    expect(waitsNear({ asked: true, forced: true, askSlot: 1_000n, ownSlot: 1_100n, askQty: 5n }, 1_151n)).toBe(true); expect(waitsNear({ asked: true, forced: true, askSlot: 1_000n, ownSlot: 1_100n, askQty: 5n }, 1_150n)).toBe(false);
  });
});
