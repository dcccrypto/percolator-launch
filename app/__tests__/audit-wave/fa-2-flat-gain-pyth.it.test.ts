// @vitest-environment node
/** fa-2, on an official (Pyth) market */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { STATUS, companions, startWindDown, liquidatePortfolio, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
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
  const s = await realWorld("verified", PRICE), { w, x, desk, ctx, wallet } = s, me = wallet.publicKey, base = { ctx, pool: x.keys, wallet: me }, core = w.programs.percolator;
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market);
  const to = (target: bigint, fresh?: () => void) => { for (let i = 0; i < 900 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 5n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; fresh?.(); } };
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
/** a rival long 10 with 550, me short 9 with 550; the price falls to 30, so the rival owes 700 and has 550; nobody closes him */
const setUp = async (t: T) => { const rival = Keypair.generate(); t.w.fund(rival.publicKey); const his = await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U), mine = await sitDown(t, 550n * U, 9n * U, false); t.to(30n * U); return { his, mine, rival }; };
const gone = (t: T) => { t.w.warp((t.market().maxStaleness as bigint) + 250_000n); invalidateReads(); };

const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
describe.skipIf(!SDK)("the same on an official (Pyth) market, where the price is too old after 600 slots (4 minutes)", () => {
  it("flat with a gain owed by a bankrupt seat, then the price stops", async () => {
    const t = await world(), rival = Keypair.generate(); t.w.fund(rival.publicKey); const his = await sitDown({ ...t, wallet: rival }, 200n * U, 10n * U), mine = await sitDown(t, 550n * U, 9n * U, false); t.to(79n * U); say("mark", t.market().markPrice, "max age, slots", t.market().maxStaleness);
    const r = await t.order(t.wallet, mine, true, PO.ALL, true); say("close", r.ok, r.code, "capital", (t.w.portfolio(mine) as Portfolio).capital, "owed", (t.w.portfolio(mine) as Portfolio).legs.map((l) => l.posPnl));
    t.w.warp(700n); invalidateReads(); say("rival", (simulateRefresh(t.w.portfolio(his), new Map([[t.x.market.toBase58(), t.market()]]), t.w.slot) as { code?: number }).code, "op12 by anybody", t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: his, markets: [t.x.market] })]).code);
    const a = await t.leave({ n: 6, warp: 216_000n }); say(a.log.join("\n  "), "got", a.got, "seated", t.seated());
    expect(t.market().status).toBe(STATUS.RESOLVED); expect(t.seated()).toBe(false);
    expect(a.got).toBeGreaterThan(700n * U);
  }, 240_000);
});
