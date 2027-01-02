// @vitest-environment node
/**
 * Review of pack A, round 4 (27 Dec), on the REAL programs. A1: anybody may put money into an account, and Core closes only an empty one: a stranger's atom in every window of the wallet, and the
 * money still goes. A8: a part closed at the slider's end, and the price moves a hair before the pay-out is worked out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { planEnter, planLeave } from "@/lib/engine/addons/seat/plans";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { sendLeave } from "@/lib/engine/addons/seat/send-leave";
import { largestPart, type Lever } from "@/lib/engine/addons/seat/leverage";
import { runPlan } from "@/lib/engine/addons/context";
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


/** a stranger with a token account of their own, and one atom for the account of this person */
const stranger = (t: Awaited<ReturnType<typeof world>>) => {
  const who = Keypair.generate(); t.w.fund(who.publicKey); const his = t.w.tokenAccount(who.publicKey, U);
  return async () => { const v = (await t.view())!, r = t.w.send(await t.ctx.lean.client.deposit({ portfolio: v.seat.portfolio, depositor: who.publicKey, sourceToken: his, amount: 1n }), [who]); invalidateReads(); expect(r.ok).toBe(true); };
};
describe.skipIf(!SDK)("A1: a stranger's atom while the wallet's window is open", () => {
  it.each([["money that waits", false], ["after a full close", true]])("%s: refused with the closing (119), and the money goes alone in the same press; the stranger's next atoms change nothing", async (_n, trades) => {
    const t = await world(); await t.put(500n * U); if (trades) { await t.order(4n * U, true); expect(await t.order(po.ALL, false, true)).toMatchObject({ ok: true }); t.later(5n); }
    const atom = stranger(t), all = freeOf((await t.view())!.account, null, (await t.view())!.core)!, was = t.has(), codes: (number | undefined)[] = [], wallet = { publicKey: t.me } as never;
    // the app's own sender around the real programs: in every window an atom comes in before the transaction does
    const sender = async ({ plan }: any) => { await atom(); const r = deliver(t.w, [t.wallet])(plan.instructions, plan.signers) as any; invalidateReads(); codes.push(r.ok ? undefined : r.code); if (!r.ok) throw new Error(`Transaction simulation failed: custom program error: 0x${r.code.toString(16)}`); return "sig"; };
    const press = () => sendLeave({ ...t.base, held: 0n }, async (plan) => { let p!: Awaited<ReturnType<typeof plan>>; await runPlan({ ctx: t.ctx, wallet, sender, sleep: async () => {} } as never, "x", async () => (p = await plan())); return p; });
    const p = await press(); expect(codes).toEqual([119, undefined]); expect(p).toMatchObject({ closes: false, kept: true }); expect(t.has() - was).toBe(all + 1n); expect((await t.view())!.account.capital).toBe(1n);
    // undisturbed, the account goes with what is left in it
    t.later(5n); const last = await planLeave({ ...t.base, held: 0n }); expect(last.closes).toBe(true); expect((deliver(t.w, [t.wallet])(last.instructions as any, last.signers as any) as any).ok).toBe(true); invalidateReads(); expect(await t.view()).toBeNull();
  }, 60_000);
  it("nobody disturbs: one request, all of it, and the account goes with it", async () => { const t = await world(); await t.put(500n * U); let n = 0; await sendLeave({ ...t.base, held: 0n }, (plan) => { n++; return t.go(plan() as never); }); expect(n).toBe(1); expect(t.has()).toBe(HAS); expect(await t.view()).toBeNull(); });
});
describe.skipIf(!SDK)("A8: the slider's end, a part closed, and the price moves against it before the pay-out is worked out", () => {
  it.each([[true, 5n], [true, 40n], [false, 5n], [false, 40n]] as const)("long: %s, by %s bps: what was worked out still goes", async (buys, bps) => {
    const t = await world(); await t.put(500n * U); const m = t.w.market(t.x.market), at = m.markPrice as bigint, l: Lever = { limits: await t.limits(), mark: at, base: at, capUsd: null, held: 0n, buys, money: 500n * U, feeBps: m.tradeFeeBps }, most = largestPart(l, 500n * U);
    expect(await t.order(most, buys)).toMatchObject({ ok: true }); expect(await t.order(most / 2n, !buys, true)).toMatchObject({ ok: true }); const v = (await t.view())!, sum = payOut(most, v, await t.limits())!, was = t.has(); expect(sum).toBeGreaterThan(200n * U);
    t.later(5n, (at * (10_000n + (buys ? -bps : bps))) / 10_000n); await t.go(planLeave({ ...t.base, held: heldOf(v), amount: sum })); expect(t.has() - was).toBe(sum);
  }, 60_000);
});
