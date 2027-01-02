// @vitest-environment node
/** fa-2 (final review A, 26 Dec), Risk's rows: a gain that somebody bankrupt owes, no position, and the price stops */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { STATUS, companions, startWindDown, liquidatePortfolio, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { planOf, planAskClose, planSettleClose, planLeave, planClear, planEnd } from "@/lib/engine/addons/seat/plans";
import { GAIN_COMES } from "@/lib/engine/addons/seat/words";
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
  const leave = async (o: { n?: number; warp?: bigint; useList?: boolean } = {}) => { const log: string[] = []; let got = 0n, cut = 0n;
    for (let i = 0; i < (o.n ?? 12) && seated(); i++) { invalidateReads(); const x = o.useList ? await list() : await ways(); log.push(`[${x.steps.join(",")}|${x.wait}${x.endIn ? `|end in ${x.endIn}` : ""}]`);
      const step: Step | undefined = x.steps.includes("end") ? "end" : x.steps[0]; if (step) { try { const p = await go(planOf[step](base)); const a = (p as { amount?: bigint }).amount; if (a) got += a; cut += (p as { cut?: bigint }).cut ?? 0n; log.push(`${step} ok${a !== undefined ? ` ${a}` : ""}`); } catch (e) { log.push(`${step}: ${(e as Error).message.slice(0, 90)}`); } }
      w.warp(o.warp ?? 30_000n); } return { got, cut, log }; };
  return { ...s, me, base, core, market, to, go, view, seated, ways, list, order, leave, size, units };
}
type T = Awaited<ReturnType<typeof world>>;
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
/** a rival long 10 with 550, me short 9 with 550; the price falls to 30, so the rival owes 700 and has 550; nobody closes him */
const setUp = async (t: T) => { const rival = Keypair.generate(); t.w.fund(rival.publicKey); const his = await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U), mine = await sitDown(t, 550n * U, 9n * U, false); t.to(30n * U); return { his, mine, rival }; };
const gone = (t: T) => { t.w.warp((t.market().maxStaleness as bigint) + 250_000n); invalidateReads(); };

describe.skipIf(!SDK)("a gain of somebody without a position, beside a bankrupt seat, in a market whose price stops", () => {
  for (const useList of [true, false]) it(`closed first, then the price stops (${useList ? "list" : "page"})`, async () => {
    const t = await world(), { mine, his } = await setUp(t);
    const r = await t.order(t.wallet, mine, true, PO.ALL, true); console.log("close:", r.ok, r.code);
    const p = t.w.portfolio(mine) as Portfolio; console.log("flat, capital", p.capital, "gain owed", p.legs.map((l) => `${l.rawBasis}/${l.posPnl}`), "equity", (await t.view())!.account.equity);
    gone(t); console.log("rival:", (simulateRefresh(t.w.portfolio(his), new Map([[t.x.market.toBase58(), t.market()]]), t.w.slot) as { code?: number }).code, "op12:", t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: his, markets: [t.x.market] })]).code);
    const a = await t.leave({ useList }); console.log(a.log.join("\n  ")); console.log("status", t.market().status, "seated", t.seated(), "got", a.got);
    expect(t.market().status).toBe(STATUS.RESOLVED);
    expect({ seated: t.seated() }).toEqual({ seated: false });
    expect(a.got).toBeGreaterThan(1_000n * U); // before: $540.10, and the gain locked until somebody else ended the market
  }, 240_000);
  it("what the market cannot pay of that gain is told with the withdrawal, to the cent", async () => {
    const t = await world(), { mine } = await setUp(t); await t.order(t.wallet, mine, true, PO.ALL, true); const due = (await t.view())!.account.equity; gone(t); const a = await t.leave();
    expect(t.seated()).toBe(false); expect(a.cut).toBeGreaterThan(10n * U); const off = due - a.got - a.cut; expect(off < 0n ? -off : off).toBeLessThan(U / 100n);
  }, 240_000);
  it("a gain that a solvent loser owes: the market is not ended for it, however long the price is gone", async () => {
    const t = await world(), rival = Keypair.generate(); t.w.fund(rival.publicKey); await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U); const mine = await sitDown(t, 550n * U, 9n * U, false); t.to(70n * U);
    expect((await t.order(t.wallet, mine, true, PO.ALL, true)).ok).toBe(true); expect((t.w.portfolio(mine) as Portfolio).legs.length).toBeGreaterThan(0); gone(t);
    await expect(planEnd(t.base)).rejects.toThrow(GAIN_COMES); expect(t.market().status).toBe(STATUS.ACTIVE);
  }, 240_000);
  it("control: the same with the position still open: 'end' is offered and all comes out", async () => {
    const t = await world(); await setUp(t); gone(t); const a = await t.leave({ useList: true, warp: 200n }); console.log("control:", a.log.join("\n  "), a.got, t.seated(), t.market().status);
    expect(t.seated()).toBe(false); expect(a.got).toBeGreaterThan(900n * U);
  }, 240_000);
});
