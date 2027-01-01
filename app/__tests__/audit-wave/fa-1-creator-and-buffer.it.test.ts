// @vitest-environment node
/** fa-1 (final review A, 26 Dec), Risk's rows: the creator's liquidity beside a winner and beside a bankrupt trader who stay away, and the loss buffer in every state of its market */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { STATUS, companions, startWindDown, liquidatePortfolio, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { lockLine, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, planBufferClose, readBuffers } from "@/lib/engine/addons/buffer";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planOf, planAskClose, planSettleClose, planLeave, planClear, planEnd, planEndMarket } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { readLeft } from "@/lib/engine/addons/my-money";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();
const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
async function world() {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, wallet } = s, me = wallet.publicKey, base = { ctx, pool: x.keys, wallet: me }, core = w.programs.percolator;
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market);
  const to = (target: bigint, fresh?: () => void) => { for (let i = 0; i < 300 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; fresh?.(); } };
  const size: number[] = [], units: number[] = [];
  const go = async <P extends EnginePlan>(plan: Promise<P>, by: Keypair = wallet): Promise<P> => { const p = await plan; refuseEnd(p);
    const t = new Transaction({ feePayer: by.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ...p.instructions);
    size.push(1 + 64 * (1 + p.signers.length) + t.compileMessage().serialize().length);
    const r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown; units: number }; invalidateReads(); units.push(Number((r as { units: unknown }).units)); if (!r.ok) throw new Error(`refused ${r.code}`); return p; };
  const view = async () => (await readSeatView(ctx, x.keys, me)), seated = () => w.exists(PO.deriveSeat(x.keys.program, x.keys.cfg, me)[0]) as boolean;
  const ways = async () => waysHere((await view())!, { address: x.market, coreState: market() }, w.slot);
  const list = async () => { invalidateReads(); return (await readLeft(ctx, me, new Set())).left[0]!; };
  const order = async (who: Keypair, account: { toBase58(): string }, buys: boolean, qty: bigint, reduceOnly: boolean) => { const v = (await PO.readSeat(s.conn, x.keys, who.publicKey))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, b = PO.orderMessage(o); return desk.fill({ order: b.toString("base64"), sig: Buffer.from(nacl.sign.detached(b, who.secretKey)).toString("base64"), key: who.publicKey.toBase58(), portfolio: account.toBase58() }); };
  const leave = async (o: { n?: number; warp?: bigint; useList?: boolean } = {}) => { const log: string[] = []; let got = 0n;
    for (let i = 0; i < (o.n ?? 12) && seated(); i++) { invalidateReads(); const x = o.useList ? await list() : await ways(); log.push(`[${x.steps.join(",")}|${x.wait}${x.endIn ? `|end in ${x.endIn}` : ""}]`);
      const step: Step | undefined = x.steps.includes("end") ? "end" : x.steps[0]; if (step) { try { const p = await go(planOf[step](base)); const a = (p as { amount?: bigint }).amount; if (a) got += a; log.push(`${step} ok${a !== undefined ? ` ${a}` : ""}`); } catch (e) { log.push(`${step}: ${(e as Error).message.slice(0, 90)}`); } }
      w.warp(o.warp ?? 30_000n); } return { got, log }; };
  return { ...s, me, base, core, market, to, go, view, seated, ways, list, order, leave, size, units };
}
type T = Awaited<ReturnType<typeof world>>;
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

const money = async (t: T, who: Keypair, n: bigint) => { const ata = getAssociatedTokenAddressSync(t.w.mint.publicKey, who.publicKey), src = t.w.tokenAccount(who.publicKey, n); t.w.send([createAssociatedTokenAccountIdempotentInstruction(who.publicKey, ata, who.publicKey, t.w.mint.publicKey), createTransferInstruction(src, ata, who.publicKey, n)], [who]).must(); return () => t.w.tokens(ata) as bigint; };
describe.skipIf(!SDK)("the creator's liquidity in a market whose price is gone for good, with one trader who never comes back", () => {
  for (const kind of ["small and winning", "bankrupt", "nobody (control)"]) it(kind, async () => {
    const t = await world(), a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }; const absent = Keypair.generate(); t.w.fund(absent.publicKey);
    if (kind.startsWith("small")) await sitDown({ ...t, wallet: absent }, 100n * U, U / 20n); if (kind === "bankrupt") await sitDown({ ...t, wallet: absent }, 550n * U, 10n * U);
    t.to(kind === "bankrupt" ? 30n * U : 102n * U); t.w.warp(9_100n);
    const read = async () => { invalidateReads(); return readLiquidity(t.ctx, a); }; const log: string[] = []; let out = 0n;
    for (let day = 0; day < 30 && !out; day += 5) { const st0 = await read(); if (st0.end === 0n) await t.go(planEndMarket(t.ctx, { cfgAddress: st0.cfgAddress, wallet: a.wallet }), t.x.creator); const st = await read(), all = st.book!.capital; const plan = await planLpWithdraw(t.ctx, { owner: a.wallet, st, amount: all }).catch((e: Error) => e); if (plan instanceof Error) { log.push(plan.message); continue; } refuseEnd(plan); const r = deliver(t.w, [t.x.creator])(plan.instructions, plan.signers) as { ok: boolean; code: unknown }; log.push(`day ${day}: ${all} locked=${st.locked} "${lockLine(st)}" -> ${r.ok ? "PAID" : r.code}`); if (r.ok) out = all; t.w.warp(5n * 216_000n); }
    say(kind, "\n", log.join("\n "));
    if (!out) { t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); const st = await read(), plan = await planLpWithdraw(t.ctx, { owner: a.wallet, st, amount: st.book!.capital }); const r = deliver(t.w, [t.x.creator])(plan.instructions, plan.signers) as { ok: boolean; code: unknown }; say("control: after a stranger's op 14", st.book!.capital, r.ok ? "PAID" : r.code); }
    expect(out > 0n).toBe(true);
  }, 240_000);
});
describe.skipIf(!SDK)("loss buffer in every state of its market", () => {
  for (const state of ["alive", "dead price", "ending, a position left", "ending, empty", "settled", "a loss was paid from it"]) it(state, async () => {
    const t = await world(), him = Keypair.generate(); t.w.fund(him.publicKey); const bal = await money(t, t.wallet, 300n * U), h = { owner: t.me };
    await t.go(planBufferAdd(t.ctx, { market: t.x.market, owner: t.me, amount: 200n * U }));
    let acc; if (state !== "ending, empty" && state !== "settled") acc = await sitDown({ ...t, wallet: him }, 550n * U, 10n * U);
    const read = async () => { invalidateReads(); return (await readBuffers(t.ctx, t.me))[0]!; };
    if (state === "a loss was paid from it") { t.to(47n * U); }
    if (state !== "alive" && !state.startsWith("a loss")) t.w.warp(9_100n);
    if (/ending|settled/.test(state)) t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); if (state === "settled") { const { resolveMarket } = await import("@percolator/lean"); t.w.send([resolveMarket(t.core, { market: t.x.market })]).must(); }
    const s0 = await read(); await t.go(planBufferAsk(t.ctx, { receipt: s0.address, ...h }));
    if (state.startsWith("a loss")) { t.to(43n * U); const q = t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: acc!, markets: [t.x.market] })]); say("op12", q.ok, q.code, "buffer now", t.market().buffer, "status", t.market().status); }
    await expect(planBufferTake(t.ctx, { receipt: s0.address, ...h })).rejects.toThrow(); t.w.warp(s0.pool.withdrawDelaySlots + s0.pool.cooldownSlots + 5n);
    const s = await read(), st = bufferState(s); const before = bal(); const rc: string[] = [];
    try { const p = await t.go(planBufferTake(t.ctx, { receipt: s.address, ...h, ...(st.at === "ready" ? { shown: st.pays } : {}) })); void p; rc.push("ok"); } catch (e) { rc.push((e as Error).message); }
    say(state, "| status", t.market().status, "| worth", s.worth, "| button", st.at, st.at === "ready" ? st.pays : "", "| received", bal() - before, rc.join());
    if (st.at === "ready") expect(bal() - before).toBe(st.pays);
  }, 240_000);
});
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
