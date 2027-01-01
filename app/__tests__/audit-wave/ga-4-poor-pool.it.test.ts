// @vitest-environment node
/** council r2 risk; kit of fa-4 (final review A, 26 Dec), Risk's rows: a winner beside a crowd of losers. Nothing ends the market while settling the others pays; what a market cannot pay is said */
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
import { settleFirst } from "./settle-first";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();
const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
async function world(pool?: bigint) {
  const s = await realWorld("user", PRICE, pool), { w, x, desk, ctx, wallet } = s, me = wallet.publicKey, base = { ctx, pool: x.keys, wallet: me }, core = w.programs.percolator;
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market);
  const to = (target: bigint, fresh?: () => void) => { for (let i = 0; i < 1500 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; fresh?.(); } };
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


/** the creator after a pump: `n` longs who stay away, the price stops, a day passes, the creator ends the market and withdraws as the page tells */
describe.skipIf(!SDK)("creator beside n absent winners, pool nearly used up", () => {
  for (const [n, top, two] of [[5, 480n, false], [9, 480n, false], [9, 480n, true]] as [number, bigint, boolean][]) it(`${n} absent, price to ${top}, both sides ${two}`, async () => {
    const t = await world(5_000n * U), a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }; let opened = 0n; const each = (10n * U) / BigInt(n);
    const read = async () => { invalidateReads(); return readLiquidity(t.ctx, a); };
    const crowd: { k: Keypair; acc: any }[] = [];
    for (let i = 0; i < n; i++) { const k = Keypair.generate(); t.w.fund(k.publicKey); for (let q = each; q > U / 100n; q = q / 2n) { try { const acc = await sitDown({ ...t, wallet: k }, two && i % 2 ? 6_000n * U : 1_000n * U, two ? q * 2n : q, !(two && i % 2)); opened += q; crowd.push({ k, acc }); break; } catch (e) { say("open", i, q, (e as Error).message); break; } } }
    say(n, "opened", opened, "of", crowd.length, "pool", (await read()).book!.capital + (await read()).book!.lockedMm);
    t.to(top * U); const s0 = await read(); const m = RC.lpModel(t.market(), s0.cfg as any, t.w.portfolio(t.x.keys.lpPortfolio), t.x.market); say("mark", t.market().markPrice, "LP eq", m.eq, "debt", m.debt, "req", m.req, "ok", m.ok);
    t.w.warp(230_000n); const st = await read(); say("end offered", st.end, "locked", st.locked); await t.go(planEndMarket(t.ctx, { cfgAddress: st.cfgAddress, wallet: a.wallet }), t.x.creator);
    let got = 0n; const log: string[] = [];
    await settleFirst(t.ctx, a, async (p) => { refuseEnd(p); return (deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean }).ok; });
    for (let i = 0; i < 12; i++) { const s = await read(), all = s.book!.capital; if (!all) break; let paid = false;
      for (const amount of [all, all / 2n, U, 10_000n, 1n]) { if (amount <= 0n) continue; const p = await planLpWithdraw(t.ctx, { owner: a.wallet, st: s, amount }); refuseEnd(p); const r = deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; log.push(`balance ${all} left ${s.left} active ${t.market().activeLegs}: ${amount} -> ${r.ok ? "PAID" : r.code}`); if (r.ok) { got += amount; paid = true; break; } }
      if (!paid) { log.push(lockLine(s)); break; } t.w.warp(300n); }
    const end = await read(); say(log.join("\n   ")); say("RESULT", n, top, "got", got, "still in", end.book!.capital, "status", t.market().status);
    if (end.book!.capital > 0n) { // control: the others are taken off by somebody else first (what a trader's own page would send)
      const { takeOut } = await import("@/lib/engine/addons/held"), { othersIn } = await import("./settle-first"); const pool = t.x.keys as any; let c = 0;
      for (const o of await othersIn(t.ctx, pool, t.x.keys.lpPortfolio)) { const x = takeOut(pool, o, new Map([[t.x.market.toBase58(), t.market()]]), t.w.slot); if (x && t.w.send(x.ixs).ok) c++; }
      const s = await read(), p = await planLpWithdraw(t.ctx, { owner: a.wallet, st: s, amount: s.book!.capital }); const r = deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; say("CONTROL: others taken off from outside", c, "balance", s.book!.capital, r.ok ? "PAID" : r.code); }
    expect(end.book!.capital).toBe(0n);
  }, 240_000);
});
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
