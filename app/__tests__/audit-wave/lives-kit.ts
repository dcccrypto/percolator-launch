import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import nacl from "tweetnacl";
import { vi } from "vitest";
import { planEnter, planLeave } from "@/lib/engine/addons/seat/plans";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { U, deliver, realWorld } from "../engine/addons/real-world";
/* eslint-disable */
export const po = companions.poolOrders, abs = (v: bigint) => (v < 0n ? -v : v), HAS = 50_000n * U;
export async function world(price: bigint, money?: bigint) {
  const s = await realWorld("user", price, money); Object.assign(s.conn, { getBalance: async () => 0 }); const { w, desk, x } = s, pool = x.keys;
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const dex = await s.ctx.lean.client.getDex(), mark = () => w.market(x.market).markPrice as bigint;
  const trader = async (wallet = Keypair.generate()) => {
    const me = wallet.publicKey, key = Keypair.generate(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me); w.fund(me);
    w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [wallet]).must();
    const base = { ctx: s.ctx, pool, wallet: me }, has = () => w.tokens(ata) as bigint;
    const go = async (plan: Promise<any>) => { const p = await plan, r = deliver(w, [wallet])(p.instructions, p.signers) as any; invalidateReads(); if (!r.ok) throw new Error(`refused (${r.code})`); return p; };
    const view = async () => { invalidateReads(); return readSeatView(s.ctx, pool, me); };
    const limits = async () => { const v = await view(); return (await readLimitsInput(s.ctx, pool.cfg, v?.seat.portfolio)).input; };
    const order = async (qty: bigint, buys: boolean, reduceOnly = false) => {
      const v = (await po.readSeat(s.conn, pool, me))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
      const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v.portfolio.toBase58() }); invalidateReads(); return r as { ok: boolean; code?: number; logs: string };
    };
    const put = async (amount: bigint) => { await go(planEnter({ ...base, key: key.publicKey, amount })); w.tick(x, desk.price, 1n); };
    /** what the page says under "You get about" (useSeat.comes, SeatTicket gets) */
    const comes = async (qty: bigint) => { const v = (await view())!, lim = await limits(), held = heldOf(v), buys = held < 0n, size = abs(held);
      const cost = expectedFill({ limits: lim, prices: [desk.price, desk.price, desk.price], mark: mark(), capUsd: null, held, buys, qty: size, feeBps: 10n })!; const q = qty < size ? qty : size, next = afterFill(s.ctx, v, buys, { px: cost.px, qty: q }); return next && payOut(size, next, lim); };
    const out = async (was: bigint) => { const v = (await view())!, held = heldOf(v), most = payOut(abs(was), v, held === 0n ? null : await limits())!, before = has(), p = await go(planLeave({ ...base, held, ...(held !== 0n ? { amount: most } : {}) })); return { got: has() - before, p }; };
    return { wallet, me, key, base, has, go, view, limits, order, put, comes, out };
  };
  /** the market's price walks to `to`, servers with it */
  const walk = (to: bigint, step = 60n) => { for (let i = 0; i < 900 && mark() !== to; i++) { const m = mark(), next = to > m ? (m * (10_000n + step)) / 10_000n : (m * (10_000n - step)) / 10_000n, p = to > m ? (next > to ? to : next) : next < to ? to : next; w.warp(30n); w.post(x, p); w.crank(x); } desk.price = mark(); invalidateReads(); return mark(); };
  return { ...s, pool, mark, trader, walk };
}
