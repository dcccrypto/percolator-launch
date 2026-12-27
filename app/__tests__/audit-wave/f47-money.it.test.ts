// @vitest-environment node
/**
 * F47 (27 Dec): the wallet is the only balance. One amount goes in, a close brings the money back, a part of it that part. On the REAL programs and through the app's own plans, from wallet to wallet:
 * no atom is lost or made on the way, what the wallet signs is what it was told, and what does not go out stays in the account, where the page shows it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { planEnter, planLeave } from "@/lib/engine/addons/seat/plans";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { NOT_AS_SHOWN } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders, HAS = 5_000n * U, abs = (v: bigint) => (v < 0n ? -v : v);
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
async function world() {
  const s = await realWorld("user", PRICE); Object.assign(s.conn, { getBalance: async () => 0 }); const { w, desk, wallet } = s, me = wallet.publicKey, pool = s.x.keys, key = Keypair.generate(), base = { ctx: s.ctx, pool, wallet: me }, nacl = (await import("tweetnacl")).default;
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const dex = await s.ctx.lean.client.getDex(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me);
  w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [wallet]).must();
  const has = () => w.tokens(ata) as bigint, bank = () => w.tokens(dex.vault) as bigint, start = has() + bank();
  const go = async (plan: Promise<{ instructions: unknown[]; signers: unknown[] }>) => { const p = await plan, r = deliver(w, [wallet])(p.instructions as any, p.signers as any) as any; invalidateReads(); if (!r.ok) throw new Error(`refused (${r.code})`); expect(has() + bank(), "an atom was lost or made").toBe(start); return p as any; };
  const view = async () => { invalidateReads(); return readSeatView(s.ctx, pool, me); }, limits = async () => { const v = (await view())!; return (await readLimitsInput(s.ctx, pool.cfg, v.seat.portfolio)).input; };
  /** an order of this browser's key, as the servers send it: the wallet signs nothing */
  const order = async (qty: bigint, buys: boolean, reduceOnly = false, worst = buys ? desk.price * 2n : desk.price / 2n) => {
    const v = (await po.readSeat(s.conn, pool, me))!, o = { seat: v.address, seq: v.seq, qty, worst, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o), was = has();
    const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v.portfolio.toBase58() }); invalidateReads(); expect(has(), "an order moves no money of the wallet").toBe(was); return r as { ok: boolean; code?: number };
  };
  const put = async (amount: bigint) => { const was = has(); await go(planEnter({ ...base, key: key.publicKey, amount })); expect(was - has(), "exactly the amount leaves the wallet").toBe(amount); w.tick(s.x, PRICE, 1n); /* an account is not closed in the slot that made it (1052) */ };
  /** what the page does after a close (useSeat out_): the chain's state after the fill, the amount worked out from it, and one signature */
  const out = async (was: bigint) => {
    const v = (await view())!, held = heldOf(v), most = payOut(abs(was), v, held === 0n ? null : await limits())!, before = has(), p = await go(planLeave({ ...base, held, ...(held !== 0n ? { amount: most } : {}) }));
    expect(has() - before, "what is signed is what arrives").toBe(p.amount); return p as { amount: bigint; closes: boolean };
  };
  const later = (slots: bigint, price = PRICE) => { for (let i = 0n; i < slots; i += 5n) w.tick(s.x, price, 5n); desk.price = price; invalidateReads(); };
  return { ...s, me, base, key, has, bank, go, view, limits, order, put, out, later, pool };
}
const levOf = (v: { account: { equity: bigint; positions: { notional: bigint }[] } }) => Number(v.account.positions[0]!.notional) / Number(v.account.equity);
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("F47: from wallet to wallet on the real programs", () => {
  it("open and close: the amount leaves, all that is left comes back, and the account is gone with its rent", async () => {
    const t = await world(); await t.put(500n * U); expect(t.has()).toBe(HAS - 500n * U); expect(await t.order(4n * U, true)).toMatchObject({ ok: true });
    const v = (await t.view())!, was = heldOf(v); expect(was).toBe(4n * U);
    const told = payOut(4n * U, afterFill(t.ctx, v, false, { px: PRICE, qty: 4n * U })!, await t.limits())!; // what the page says before the press
    expect(await t.order(po.ALL, false, true)).toMatchObject({ ok: true }); const p = await t.out(was);
    expect(p.closes).toBe(true); expect(await t.view()).toBeNull(); expect(abs(p.amount - told)).toBeLessThan(2n * U); expect(HAS - t.has()).toBeGreaterThan(0n); expect(HAS - t.has()).toBeLessThan(12n * U); // the spread and the fee, nothing else
  });
  it("adding takes the amount from the wallet, a part of a close pays that part, and what stays open keeps its leverage", async () => {
    const t = await world(); await t.put(300n * U); await t.order(3n * U, true); await t.put(200n * U); await t.order(2n * U, true); expect(t.has()).toBe(HAS - 500n * U); let v = (await t.view())!; const lev = levOf(v), was = heldOf(v); expect(was).toBe(5n * U);
    expect(await t.order(was / 4n, false, true)).toMatchObject({ ok: true }); const p = await t.out(was); v = (await t.view())!;
    expect(p.closes).toBe(false); expect(p.amount).toBeGreaterThan(110n * U); expect(p.amount).toBeLessThan(125n * U); expect(Math.abs(levOf(v) - lev)).toBeLessThan(0.03); expect(heldOf(v)).toBe(was - was / 4n);
    const rest = heldOf(v); await t.order(po.ALL, false, true); await t.out(rest); expect(await t.view()).toBeNull(); expect(HAS - t.has()).toBeLessThan(15n * U);
  });
  it("a part near the market's most leverage: never more than the program lets go, and it goes through", async () => {
    const t = await world(); await t.put(500n * U); let q = 40n * U; while (q > U && !(await t.order(q, true)).ok) q -= U / 2n; const was = heldOf((await t.view())!); expect(was).toBeGreaterThan(0n);
    await t.order(was / 2n, false, true); const v = (await t.view())!, most = payOut(was, v, await t.limits())!; expect(most).toBeLessThanOrEqual(freeOf(v.account, await t.limits(), v.core)!); const p = await t.out(was); expect(p.amount).toBe(most); expect(heldOf((await t.view())!)).toBe(was - was / 2n);
  });
  it("turned round: no money moves, it stands behind the new side, and the next close brings all of it back", async () => {
    const t = await world(); await t.put(500n * U); await t.order(3n * U, true); expect(await t.order(5n * U, false)).toMatchObject({ ok: true }); expect(heldOf((await t.view())!)).toBe(-2n * U); expect(t.has()).toBe(HAS - 500n * U);
    await t.order(po.ALL, true, true); expect((await t.out(-2n * U)).closes).toBe(true); expect(HAS - t.has()).toBeLessThan(15n * U);
  });
  it("a close that is refused: no pay-out is made for it, whatever was read before, and nothing has moved", async () => {
    const t = await world(); await t.put(500n * U); await t.order(4n * U, true); const has = t.has();
    expect((await t.order(po.ALL, false, true, PRICE * 2n)).ok).toBe(false); expect(heldOf((await t.view())!)).toBe(4n * U);
    await expect(planLeave({ ...t.base, held: 0n })).rejects.toThrow(NOT_AS_SHOWN); expect(payOut(4n * U, (await t.view())!, await t.limits())).toBe(0n); expect(t.has()).toBe(has);
  });
  it("money that waits, and another device opens with it before the page has read that: \"Send to wallet\" takes nothing from behind the position", async () => {
    const t = await world(); await t.put(500n * U); expect(await t.order(4n * U, true)).toMatchObject({ ok: true }); const has = t.has(), lev = levOf((await t.view())!);
    expect((await planLeave(t.base)).amount, "without the page's word for the position the program lets a part of it go").toBeGreaterThan(50n * U);
    await expect(planLeave({ ...t.base, held: 0n })).rejects.toThrow(NOT_AS_SHOWN); await expect(planLeave({ ...t.base, held: 3n * U })).rejects.toThrow(NOT_AS_SHOWN); await expect(planLeave({ ...t.base, held: -4n * U })).rejects.toThrow(NOT_AS_SHOWN);
    expect(t.has()).toBe(has); expect(levOf((await t.view())!)).toBe(lev); expect((await planLeave({ ...t.base, held: 4n * U })).amount).toBeGreaterThan(50n * U);
    // and the other way round: the page still shows a position that is closed by now
    await t.order(po.ALL, false, true); await expect(planLeave({ ...t.base, held: 4n * U })).rejects.toThrow(NOT_AS_SHOWN); expect(t.has()).toBe(has); expect((await planLeave({ ...t.base, held: 0n })).closes).toBe(true);
  });
  it("closed by somebody else: the money waits, and one signature brings all of it", async () => {
    const t = await world(); await t.put(500n * U); await t.order(4n * U, true); const v = (await t.view())!, seat = v.address;
    const b = t.w.data(t.pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); t.w.setData(t.pool.cfg, t.pool.program, b); t.w.tick(t.x, PRICE); t.w.send([po.closeWinner(t.pool, { seat, portfolio: v.seat.portfolio })]).must(); t.later(5n);
    const { planSettleClose } = await import("@/lib/engine/addons/seat/plans"); await t.go(planSettleClose(t.base)); const now = (await t.view())!; expect(heldOf(now)).toBe(0n);
    const waits = freeOf(now.account, null, now.core)!; expect(waits).toBeGreaterThan(480n * U); const has = t.has(); t.later(200n); const p = await t.go(planLeave(t.base)); expect(t.has() - has).toBe(p.amount); expect(p.amount).toBe(waits); expect(await t.view()).toBeNull();
  });
  it("money that waits is used first: the next order takes only the rest from the wallet", async () => {
    const t = await world(); await t.put(100n * U); const v = (await t.view())!; expect(freeOf(v.account, null, v.core)).toBe(100n * U); await t.put(150n * U); expect(t.has()).toBe(HAS - 250n * U); expect(await t.order(2n * U, false)).toMatchObject({ ok: true }); await t.order(po.ALL, true, true); await t.out(-2n * U); expect(HAS - t.has()).toBeLessThan(10n * U);
  });
  it("a hundred and twenty steps by dice, longs and shorts: at every one the wallet and the vault together hold the same atoms, and at the end all of it is back but the costs", async () => {
    const t = await world(); let seed = 4747, costs = 0n; const r = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return (seed >> 12) % n; /* the low bits of such a generator only take turns: no short was ever thrown */ }, sides = { long: 0, short: 0 };
    for (let i = 0; i < 120; i++) {
      const v = await t.view(), held = v ? heldOf(v) : 0n, size = abs(held);
      if (!held) { const m = BigInt(20 + r(300)) * U; await t.put(m); const long = r(2) === 0; if ((await t.order((m * U) / PRICE, long)).ok) sides[long ? "long" : "short"]++; else await t.go(planLeave(t.base)); costs += m / 50n; }
      else if (r(3) === 0) { const m = BigInt(10 + r(100)) * U; await t.put(m); await t.order((m * U) / PRICE, held > 0n); costs += m / 50n; }
      else { const part = [25n, 50n, 100n][r(3)]!; if ((await t.order(part === 100n ? po.ALL : (size * part) / 100n, held < 0n, true)).ok) await t.out(held); }
      t.later(5n);
    }
    const v = await t.view(); if (v && heldOf(v)) { const held = heldOf(v); expect(await t.order(po.ALL, held < 0n, true)).toMatchObject({ ok: true }); await t.out(held); } else if (v) await t.go(planLeave(t.base));
    expect(sides.long).toBeGreaterThan(2); expect(sides.short).toBeGreaterThan(2);
    expect(await t.view()).toBeNull(); expect(HAS - t.has()).toBeGreaterThan(0n); expect(HAS - t.has()).toBeLessThan(costs);
  }, 180_000);
});
