// @vitest-environment node
/** fa-4 (final review A, 26 Dec), Risk's rows: a winner beside a crowd of losers. Nothing ends the market while settling the others pays; what a market cannot pay is said */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { STATUS, companions, startWindDown, liquidatePortfolio, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { lockLine, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, planBufferClose, readBuffers } from "@/lib/engine/addons/buffer";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planOf, planAskClose, planSettleClose, planLeave, planClear, planEnd } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { readLeft } from "@/lib/engine/addons/my-money";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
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

describe.skipIf(!SDK)("a winner beside a crowd of losers, nobody else looks after the market", () => {
  for (const [n, how] of [[7, "alive"], [12, "ending"], [12, "ending, half of them bankrupt"], [7, "dead, on the list"], [7, "gone price, holder"]] as [number, string][]) it(`${n} losers, ${how}`, async () => {
    const t = await world(), crowd: Keypair[] = []; const mine = await sitDown(t, 2_000n * U, 12n * U, false);
    for (let i = 0; i < n; i++) { const k = Keypair.generate(); t.w.fund(k.publicKey); await sitDown({ ...t, wallet: k }, how.includes("half") && i % 2 ? 40n * U : 200n * U, U); crowd.push(k); }
    const eq = () => t.view().then((v) => v!.account.equity); t.to(how.includes("half") ? 55n * U : 70n * U); const e0 = await eq();
    if (how === "alive" || how.startsWith("dead")) { const r = await t.order(t.wallet, mine, true, PO.ALL, true); if (!r.ok) say("close refused", r.code); }
    if (how !== "alive") t.w.warp(4_600n + (how.includes("holder") ? 0n : 0n)); if (how.startsWith("ending")) t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); invalidateReads();
    t.size.length = 0; t.units.length = 0; const r = await t.leave({ useList: true, warp: 200n, n: 20 });
    say(n, how, "\n  ", r.log.join("\n   "), "\n  equity then", e0, "got", r.got, "seated", t.seated(), "status", t.market().status, "bytes", Math.max(...t.size), "units", Math.max(...t.units));
    expect(t.seated()).toBe(false); if (!how.includes("half")) expect(e0 - r.got).toBeLessThan(U / 100n); expect(Math.max(...t.size)).toBeLessThanOrEqual(1232 - 120);
  }, 240_000);
});
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
