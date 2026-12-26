// @vitest-environment node
/** fa-1 (final review A, 26 Dec), Risk's row: the same in a dex that the markets have moved away from. The panel's own steps, one after the other */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { STATUS, companions, startWindDown, liquidatePortfolio, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { lockLine, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, planBufferClose, readBuffers } from "@/lib/engine/addons/buffer";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { poolsElsewhere, readLeft as left } from "@/lib/engine/addons/my-money";
import { planOf, planAskClose, planSettleClose, planLeave, planClear, planEnd, planEndMarket } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { readLeft } from "@/lib/engine/addons/my-money";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, movedOn, sitDown } from "../engine/addons/real-world";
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
describe.skipIf(!SDK)("after the markets moved to another dex, nobody prices the old market: its creator's liquidity", () => {
  for (const absent of [true, false]) it(absent ? "one trader with a $5 position never comes back" : "control: nobody has a position", async () => {
    const t = await world(), him = Keypair.generate(), a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }; t.w.fund(him.publicKey);
    if (absent) await sitDown({ ...t, wallet: him }, 20n * U, U / 20n); t.w.warp(4_600n); const ctx = movedOn(t.ctx); invalidateReads();
    const rows = await poolsElsewhere(ctx, a.wallet); say("the portfolio says: your liquidity", rows.map((r) => r.capital), "-> Withdraw it on My markets"); let paid = 0n;
    for (let day = 1; day <= 60 && !paid; day += 15) { t.w.warp(15n * 216_000n); invalidateReads(); const st0 = await readLiquidity(ctx, a); if (st0.end === 0n) await t.go(planEndMarket(ctx, { market: st0.market, dex: st0.cfg.dex, wallet: a.wallet }), t.x.creator); invalidateReads(); const st = await readLiquidity(ctx, a), p = await planLpWithdraw(ctx, { owner: a.wallet, st, amount: st.book!.capital }); refuseEnd(p); const r = deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; say("day", day + 14, st.book!.capital, r.ok ? "PAID" : `refused ${r.code}`, "|", lockLine(st)); if (r.ok) paid = st.book!.capital; }
    // the absent trader himself is offered the way that would free it
    if (absent) { const l = (await left(ctx, him.publicKey, new Set())).left[0]!; say("the trader's list offers", l.steps); }
    expect(paid).toBeGreaterThan(0n);
  }, 240_000);
});
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
