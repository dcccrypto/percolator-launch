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


/** traders stay away, the price stops, a day passes; the creator does what the page says: End the market, "Withdraw a small amount first: the rest comes free with the next ones", then the rest */
describe.skipIf(!SDK)("creator beside n absent traders", () => {
  for (const [n, qty, top] of [[9, 10n, 110n], [5, 18n, 110n], [9, 10n, 90n], [9, 10n, 200n], [9, 10n, 300n]] as [number, bigint, bigint][]) it(`${n} absent traders with ${qty} each, price 100 to ${top}`, async () => {
    const t = await world(), a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }, crowd: any[] = [];
    const read = async () => { invalidateReads(); return readLiquidity(t.ctx, a); };
    for (let i = 0; i < n; i++) { const k = Keypair.generate(); t.w.fund(k.publicKey); crowd.push(await sitDown({ ...t, wallet: k }, 2_000n * U, qty * U)); }
    t.to(top * U); t.w.warp(217_000n); const st0 = await read(); expect(st0.end).toBe(0n); await t.go(planEndMarket(t.ctx, { cfgAddress: st0.cfgAddress, wallet: a.wallet }), t.x.creator);
    const log: string[] = []; let got = 0n;
    const press = async (amount: bigint) => { const s = await read(), p = await planLpWithdraw(t.ctx, { owner: a.wallet, st: s, amount }); refuseEnd(p); const r = deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; if (r.ok) got += amount; return r.ok ? "PAID" : `refused ${r.code}`; };
    const look = async (what: string) => { const s = await read(); log.push(`[${what}] balance ${s.book?.capital} | page: "${lockLine(s)}" | others settled with it ${s.settles} | open positions in the market ${t.market().activeLegs}`); return s.book!.capital; };
    const first = await settleFirst(t.ctx, a, async (p) => { refuseEnd(p); return (deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean }).ok; }); log.push(`settle: ${first.presses} presses`); expect(first.presses).toBe(n > 5 ? 1 : 0);
    let all = await look("after End the market"); log.push(`   all: ${await press(all)}`); all = (await read()).book!.capital;
    if (all) { log.push(`   $100: ${await press(100n * U)}`); log.push(`   $0.000001: ${await press(1n)}`);
      for (let day = 1; day <= 30; day += 29) { t.w.warp(BigInt(day) * 216_000n); all = await look(`day ${day}`); if (!all) break; log.push(`   all: ${await press(all)}`); }
      // the most that does come out, searched by hand (the page has no such search)
      all = (await read()).book!.capital; const was = got; for (let part = all / 2n; part >= U; part /= 2n) while ((await press(part)) === "PAID"); if (all) log.push(`   all that comes out in ever smaller presses, by hand: ${got - was} of ${all}`); await look("then"); }
    const kept = (await read()).book!.capital; say(`\nRESULT ${n} absent x ${qty}, price ${top}: got ${got}, KEPT IN ${kept}, status ${t.market().status}\n  ${log.join("\n  ")}`);
    if (kept) { const { takeOut } = await import("@/lib/engine/addons/held"), { othersIn } = await import("./settle-first"), pool = t.x.keys as any; let c = 0;
      for (const o of (await othersIn(t.ctx, pool, t.x.keys.lpPortfolio)).filter((o) => o.book.legs.some((l) => l.rawBasis > 0n))) { const x = takeOut(pool, o, new Map([[t.x.market.toBase58(), t.market()]]), t.w.slot); if (x && t.w.send(x.ixs).ok) c++; }
      const s = await read(); say(`  CONTROL: the same steps for the ${c} others that are left, sent on their own by anybody; then the same press for all ${s.book!.capital}: ${await press(s.book!.capital)}`); }
    expect(kept).toBe(0n);
  }, 240_000);
});
/** ONE trader stays away. Another, who won, uses their own way out first (the page's steps, nothing else); then the creator withdraws. CONTROL: the creator goes first */
describe.skipIf(!SDK)("creator beside one absent trader, after another one has left", () => {
  for (const [otherFirst, pool, qty, top] of [[true, 50_000n, 45n, 110n], [false, 50_000n, 45n, 110n], [true, 5_000n, 4n, 300n], [false, 5_000n, 4n, 300n]] as [boolean, bigint, bigint, bigint][]) it(`pool $${pool}, two traders with ${qty}, price 100 to ${top}, first out: ${otherFirst ? "the other trader" : "the creator (CONTROL)"}`, async () => {
    const t = await world(pool * U), a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }, bob = Keypair.generate(); t.w.fund(bob.publicKey);
    const read = async () => { invalidateReads(); return readLiquidity(t.ctx, a); };
    await sitDown(t, 5_000n * U, qty * U); await sitDown({ ...t, wallet: bob }, 5_000n * U, qty * U);
    t.to(top * U); t.w.warp(217_000n); const log: string[] = []; let got = 0n;
    if (otherFirst) { const r = await t.leave({ warp: 100n, n: 10 }); log.push(`the other trader: ${r.log.join(" ")}; got ${r.got}, out ${!t.seated()}`); }
    const press = async (amount: bigint) => { const s = await read(), p = await planLpWithdraw(t.ctx, { owner: a.wallet, st: s, amount }); refuseEnd(p); const r = deliver(t.w, [t.x.creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; if (r.ok) got += amount; return r.ok ? "PAID" : `refused ${r.code}`; };
    const look = async (what: string) => { const s = await read(); log.push(`[${what}] status ${s.status} balance ${s.book?.capital} | page: "${lockLine(s)}" | end offered ${s.end} | others settled with it ${s.settles} | open positions in the market ${t.market().activeLegs}`); return s; };
    let s = await look("the creator comes"); if (s.end === 0n) { await t.go(planEndMarket(t.ctx, { cfgAddress: s.cfgAddress, wallet: a.wallet }), t.x.creator); s = await look("ended"); }
    for (const day of [0n, 1n, 100n]) { t.w.warp(day * 216_000n + 5n); s = await look(`day ${day}`); if (!s.book!.capital) break; log.push(`   all: ${await press(s.book!.capital)}`); }
    const was = got, all = (await read()).book!.capital; for (let part = all / 2n; part >= U; part /= 2n) while ((await press(part)) === "PAID"); if (all) log.push(`   all that comes out in ever smaller presses, by hand: ${got - was} of ${all}`);
    const kept = (await read()).book!.capital; say(`\nRESULT pool $${pool}, price ${top}, first out ${otherFirst ? "the other trader" : "the creator (CONTROL)"}: creator got ${got}, KEPT IN ${kept}\n  ${log.join("\n  ")}`);
    if (kept) { const { takeOut } = await import("@/lib/engine/addons/held"), { othersIn } = await import("./settle-first"), pk = t.x.keys as any; let c = 0;
      for (const o of (await othersIn(t.ctx, pk, t.x.keys.lpPortfolio)).filter((o) => o.book.legs.some((l) => l.rawBasis > 0n))) { const x = takeOut(pk, o, new Map([[t.x.market.toBase58(), t.market()]]), t.w.slot); if (x && t.w.send(x.ixs).ok) c++; }
      say(`  CONTROL: the app's own steps (takeOut) for the ${c} absent one(s), sent by anybody, then the same press for all: ${await press((await read()).book!.capital)}`); }
    expect(kept).toBe(0n);
  }, 240_000);
});
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
