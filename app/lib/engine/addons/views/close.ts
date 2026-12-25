/**
 * Closing a position on an RC market, and (on a page of its own) ending a market. The chain is the judge: the app test-runs the very transaction it would send and offers only
 * what that run accepts. It never says "cannot close" from a rule of its own, and no Close, whatever it is refused for, ends a market: `planRcExit` hands out Core's
 * StartWindDown to `endMarketFlow` only.
 */
import type { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parsePortfolio } from "@percolator/lean";
import { getPriorityFee } from "@/lib/tx";
import type { AddonFlowDeps, AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { errorCodeOf, sendPlan, EngineRefusal } from "../../send";
import { formatUnits } from "../../units";
import { simulatePlan, tokenBalanceOf } from "./lp-withdraw";
import { crankRelayFlow, discoverRelayCfg, planCrankRelay, planRcExit, plainRcRefusal, readAhead } from "./rc";

const { feedRelay: F, riskController: RC } = companions;
const BPS = 10_000n, CENT = 10_000n;
/** how far from the price it was shown a close may still fill */
const TOLERANCE_BPS = 100n;
/** test runs one press may cost, at the most */
export const MAX_RUNS = 64;

/** what the person said yes to: this much (absent = all), not worse than this price, after putting this much USDC in. `untested`: the network did not answer the test run, and they send it anyway. `asked`: the size
 * the first press was about (absent = the whole position), so that a new answer is about the same */
export interface CloseYes { qty?: bigint; limitPx?: bigint; deposit?: bigint; untested?: boolean; asked?: bigint }
/** a close the chain accepted in a test run: what it fills at and costs against the last price (null = no trade in it: only dust is cleared) */
export interface Offer extends CloseYes { px: bigint | null; cost: bigint }
/** the last price of the market a plan was made for. `ageSlots`: only when it is older than the market allows */
interface Price { mark: bigint; ageSlots?: bigint; long: boolean; held: bigint }

/** a close is not sent, because the person has to hear something first: what can be closed, or why nothing can. Nothing in it can end a market */
export class CloseAnswer extends Error {
  constructor(readonly price: Price, readonly offers: Offer[], readonly why: { code: number | null; money: boolean; wallet: bigint } | null) {
    super(offers.length ? "Look at the price and press again to close." : "This position cannot close right now."); this.name = "CloseAnswer";
  }
}
export const priceText = (px: bigint): string => `$${formatUnits(px, 6, px >= 1_000_000n ? 4 : 6)}`;

class NoAnswer extends Error {}
type Plan = Awaited<ReturnType<typeof planRcExit>>;
type Run = { ok: true; plan: EnginePlan; px: bigint | null; cost: bigint; capital: bigint; equity: bigint; pending: bigint } | { ok: false; code: number };
/** too little collateral: for the loss, for the margin of what stays, for the pool's spread */
const isMoney = (code: number) => code === 107 || code === 108;

/** the RC's last fill event `[152, qty, px, utilFee, buys]` in a test run */
function fillOf(logs: readonly string[]): { qty: bigint; px: bigint; fee: bigint } | null {
  const last = logs.filter((l) => l.startsWith(`Program log: 0x${RC.EVT_FILL.toString(16)}, `)).pop();
  if (!last) return null;
  const [, qty, px, fee] = last.slice(13).split(", ").map(BigInt);
  return { qty, px, fee };
}

async function bench(d: AddonFlowDeps, cfgAddress: PublicKey) {
  const owner = d.wallet.publicKey, ahead = await readAhead(d.ctx, cfgAddress, owner);
  const account = ahead.account ?? (await d.ctx.lean.findAccount(owner))?.address;
  if (!account) throw new Error("no trading account: nothing to close");
  const source = getAssociatedTokenAddressSync(d.ctx.lean.deployment.quoteMint, owner);
  let runs = 0, stale = false;
  const test = async (plan: EnginePlan, market: PublicKey, mark: bigint): Promise<Run> => {
    runs++;
    // the same instructions as the send, its fee line too (lib/tx.ts sendTx): only the blockhash differs
    const r = await simulatePlan(d.ctx, { owner, instructions: plan.instructions, dest: account, microLamports: await getPriorityFee(d.ctx.conn).catch(() => undefined) });
    if (!r.ok) {
      if (r.rpcFailed) throw new NoAnswer();
      if (r.code !== null) return { ok: false, code: r.code };
      throw new Error(/AccountNotFound|InsufficientFundsForFee/.test(r.errText ?? "") ? "Your wallet has no SOL for the network fee. Nothing was sent." : `The network refused the test run: ${r.errText}. Nothing was sent.`);
    }
    const f = fillOf(r.logs), p = parsePortfolio(r.data);
    return { ok: true, plan, px: f?.px ?? null, cost: f ? ((f.px > mark ? f.px - mark : mark - f.px) * f.qty) / 1_000_000n + f.fee : 0n, capital: p.capital, equity: p.capital + p.totalLockedMm, pending: p.legs.find((l) => l.market.equals(market) && l.posPnl > 0n)?.posPnl ?? 0n };
  };
  /** one plan and its test run; the other markets' refreshes go in only once Core asked for them (122): a refresh of one under water is refused itself */
  const tryPlan = async (ctx: AddonsContext, a: CloseYes & { end?: boolean }): Promise<{ plan: Plan; run: Run }> => {
    const make = async (refreshOthers: boolean) => {
      const plan = await planRcExit(ctx, { owner, account, cfgAddress, qty: a.qty, limitPx: a.limitPx, end: a.end, refreshOthers });
      if (a.deposit) plan.instructions = [...(await d.ctx.lean.planDeposit({ owner, account, sourceToken: source, amount: a.deposit })).instructions, ...plan.instructions];
      return plan;
    };
    let plan = await make(stale && !a.end);
    if (a.untested) return { plan, run: { ok: true, plan, px: null, cost: 0n, capital: 0n, equity: 0n, pending: 0n } };
    let run = await test(plan, plan.market, plan.price.mark);
    if (!run.ok && run.code === 122 && !stale) { stale = !a.end; plan = await make(true); run = await test(plan, plan.market, plan.price.mark); }
    return { plan, run };
  };
  return { owner, account, ahead: ahead.ctx, tryPlan, left: () => MAX_RUNS - runs, wallet: async () => tokenBalanceOf(await d.ctx.conn.getAccountInfo(source, "confirmed").catch(() => { throw new NoAnswer(); })) };
}
type Bench = Awaited<ReturnType<typeof bench>>;

/** the values strictly between `lo` and `hi`, at most `n`, evenly apart (or by the same factor when they are far apart) */
function between(lo: bigint, hi: bigint, n: number): bigint[] {
  const far = hi > 8n * (lo > 0n ? lo : 1n), k = Math.pow(Number(hi) / Math.max(1, Number(lo)), 1 / (n + 1));
  return [...new Set([...Array(n).keys()].map((i) => (far ? BigInt(Math.round(Math.max(1, Number(lo)) * k ** (i + 1))) : lo + ((hi - lo) * BigInt(i + 1)) / BigInt(n + 1))))].filter((x) => x > lo && x < hi);
}

/** the roundest number strictly between them: sizes people opened are round, so a limit made of them is too */
function roundest(lo: bigint, hi: bigint): bigint[] {
  for (let unit = 10n ** 18n; unit > 0n; unit /= 10n) { const x = ((hi - 1n) / unit) * unit; if (x > lo) return [x]; }
  return [];
}

/** the largest size below `top` (which was refused) that the chain takes, to about 1 %; the caps the client knows are only the first guess */
async function largest(t: Bench, top: bigint, guess: bigint, deposit?: bigint): Promise<{ qty: bigint; run: Run & { ok: true } } | null> {
  let best: { qty: bigint; run: Run & { ok: true } } | null = null, hi = top, next = [1n, top / 64n, top / 8n, top / 2n, (top * 7n) / 8n, guess, guess + guess / 100n + 1n];
  for (let round = 0; round < 7 && next.length && t.left() >= next.length; round++) {
    const seen = await Promise.all([...new Set(next)].filter((q) => q > 0n && q < top).map(async (qty) => ({ qty, run: (await t.tryPlan(t.ahead, { qty, deposit })).run })));
    for (const s of seen) if (s.run.ok && (!best || s.qty > best.qty)) best = { qty: s.qty, run: s.run };
    if (!best) return null;
    for (const s of seen) if (!s.run.ok && s.qty > best.qty && s.qty < hi) hi = s.qty;
    next = hi - best.qty <= best.qty / 100n + 1n ? [] : [...roundest(best.qty, hi), ...between(best.qty, hi, 3)];
  }
  return best;
}
/** the least deposit (whole cents) with which this close goes through; `rich`: it does with the whole `wallet`. That run shows what the close takes, so the first guess is nearly always it */
async function least(t: Bench, qty: bigint | undefined, wallet: bigint, rich: Run & { ok: true }): Promise<Offer> {
  let hi = wallet, best = rich, lo = 0n;
  const cents = (x: bigint) => { const c = ((x + CENT - 1n) / CENT) * CENT; return c < CENT ? CENT : c; };
  let next = [cents(wallet - rich.equity)];
  for (let round = 0; round < 5 && next.length && t.left() >= next.length; round++) {
    const seen = await Promise.all([...new Set(next)].filter((x) => x > lo && x < hi).map(async (deposit) => ({ deposit, run: (await t.tryPlan(t.ahead, { qty, deposit })).run })));
    if (!seen.length && round) break;
    for (const s of seen) if (s.run.ok && s.deposit < hi) { hi = s.deposit; best = s.run; }
    for (const s of seen) if (!s.run.ok && s.deposit > lo && s.deposit < hi) lo = s.deposit;
    next = (round === 0 && best !== rich) || hi - lo <= CENT + lo / 50n ? [] : between(lo, hi, 4).map(cents);
  }
  return { ...(qty === undefined ? {} : { qty }), deposit: hi, px: best.px, cost: best.cost };
}

/** what the chain would take now of `qty` (absent = the whole position), after `first`, the test run of just that */
async function ask(t: Bench, qty: bigint | undefined, { plan, run }: { plan: Plan; run: Run }): Promise<CloseAnswer> {
  const { price } = plan, asked = qty === undefined ? {} : { asked: qty }, worst = (o: Offer): Offer => (o.px === null ? { ...o, ...asked } : { ...o, ...asked, limitPx: price.long ? (o.px * (BPS - TOLERANCE_BPS)) / BPS : (o.px * (BPS + TOLERANCE_BPS) + BPS - 1n) / BPS });
  if (run.ok) return new CloseAnswer(price, [worst({ ...(qty === undefined ? {} : { qty }), px: run.px, cost: run.cost })], null);
  const top = qty !== undefined && qty < price.held ? qty : price.held, wallet = await t.wallet(), funds = { deposit: wallet };
  const [part, rich] = await Promise.all([largest(t, top, plan.cap), wallet > 0n ? t.tryPlan(t.ahead, { qty, ...funds }).then((r) => r.run) : null]);
  const offers: Offer[] = [];
  if (rich?.ok) offers.push(await least(t, qty, wallet, rich));
  if (part) offers.push({ qty: part.qty, px: part.run.px, cost: part.run.cost });
  if (!offers.length && rich) { const less = await largest(t, top, plan.cap, wallet); if (less) offers.push(await least(t, less.qty, wallet, less.run)); }
  // with all the wallet's money behind it the chain names what is wrong besides the money
  return new CloseAnswer(price, offers.map(worst), { code: rich && !rich.ok ? rich.code : run.code, money: isMoney(run.code), wallet });
}
/** the network did not answer a test run: say so, and let them send the plain close. Its worst price leaves room for the pool's spread, which no run could show */
function untested(plan: Plan, qty: bigint | undefined): CloseAnswer {
  const { mark, long } = plan.price, bps = plan.spreadBps + TOLERANCE_BPS;
  return new CloseAnswer(plan.price, [{ ...(qty === undefined ? {} : { qty, asked: qty }), untested: true, px: null, cost: 0n, limitPx: long ? (mark * (BPS - bps)) / BPS : (mark * (BPS + bps) + BPS - 1n) / BPS }], null);
}

/** bring a price in, if a test run says that the market's relay would take one now (it asks the wallet) */
async function bringPrice(d: AddonFlowDeps, market: PublicKey): Promise<boolean> {
  try {
    const relay = await discoverRelayCfg(d.ctx, market);
    if (!relay || relay.cfg.halt !== 0) return false;
    const r = await simulatePlan(d.ctx, { owner: d.wallet.publicKey, instructions: (await planCrankRelay(d.ctx, { cfg: relay.address })).instructions, dest: relay.address });
    if (!r.ok || !F.crankLanded(relay.cfg, F.parseRelayCfg(r.data))) return false;
    d.onStatus?.("Updating the price…");
    return (await crankRelayFlow(d, relay.address)).landed;
  } catch { return false; /* the close itself says what is wrong */ }
}

/** send a plan that a test run accepted, once; a refusal by the chain (something changed in between) comes back as its code */
async function sendOnce(d: AddonFlowDeps, plan: EnginePlan): Promise<{ signature: string } | { code: number; error: unknown }> {
  try { return { signature: await (d.sender ?? sendPlan)({ connection: d.ctx.conn, wallet: d.wallet, plan }) }; } catch (error) { const code = errorCodeOf(error); if (code === null) throw error; return { code, error }; }
}
const refusal = (d: AddonFlowDeps, flow: string, code: number, e: unknown) => new EngineRefusal(code, plainRcRefusal(code) ?? d.ctx.lean.explainError(e), flow, e);

/**
 * Close (all or `qty` of) the wallet's position. The transaction is test-run first. It is sent at once when the price is a live one and the chain takes all that was asked for;
 * otherwise the person is told first (CloseAnswer: price, age, cost, a part, a deposit, or why nothing goes) and presses again with `yes`.
 */
export async function closeRcPositionFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; qty?: bigint; yes?: CloseYes }): Promise<{ signature: string; exitCase: number }> {
  const t = await bench(d, a.cfgAddress), asked = a.yes ? a.yes.asked : a.qty; let want: CloseYes = a.yes ?? { qty: asked };
  d.onStatus?.("Checking the close with the network…");
  for (let i = 0, cranked = false; ; i++) {
    const ctx = i ? d.ctx : t.ahead; // the first plan reads the press's own batch, every later one reads afresh
    let plan: Plan | null = null;
    try {
      const r = await t.tryPlan(ctx, want); plan = r.plan;
      const first = r.run, asks = plan.price.ageSlots !== undefined && plan.steps.some((s) => s.op === "trade");
      if (first.ok && (a.yes || !asks)) {
        d.onStatus?.("Closing…");
        const s = await sendOnce(d, first.plan);
        if ("signature" in s) return { signature: s.signature, exitCase: plan.exitCase };
        if (i >= 3) throw refusal(d, first.plan.label, s.code, s.error);
        want = { ...want, untested: false }; // the chain answers again: ask it before the wallet is asked once more
        await (d.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))))(1500);
        continue;
      }
      if (!first.ok && first.code === 1023) throw refusal(d, plan.label, 1023, null); // the position changed: there is nothing here to close
      if (!first.ok && !cranked && !a.yes && plan.price.ageSlots !== undefined) { cranked = true; if (await bringPrice(d, plan.market)) continue; }
      const fresh = i || a.yes ? await bench(d, a.cfgAddress) : t;
      throw await ask(fresh, asked, a.yes ? await fresh.tryPlan(fresh.ahead, { qty: asked }) : r);
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e;
      plan ??= await planRcExit(d.ctx, { owner: t.owner, account: t.account, cfgAddress: a.cfgAddress, qty: asked });
      throw untested(plan, asked);
    }
  }
}

/** what ending the market leaves the person with: free in their account, and a gain the market still has to pay out (it can come to less) */
export interface EndCheck { mark: bigint; capital: bigint; pending: bigint; /** the close was refused for too little collateral */ money: boolean }
/**
 * Emergency: end a market, for everyone and for good. Both presses (`sure` = the second one) first ask the chain for a close again; whatever it takes, also with a deposit, is offered
 * instead (CloseAnswer) and the market stays open. Not possible without an answer from the network.
 */
export async function endMarketFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; sure?: boolean }): Promise<EndCheck | { signature: string }> {
  const t = await bench(d, a.cfgAddress);
  d.onStatus?.("Checking with the network whether your position can close…");
  try {
    const r = await t.tryPlan(t.ahead, {});
    if (r.plan.price.ageSlots === undefined) throw new Error("This market has a live price or has ended already, so there is nothing to end. Use Close.");
    const answer = await ask(t, undefined, r);
    if (answer.offers.length) throw answer;
    const { run } = await t.tryPlan(d.ctx, { end: true });
    if (!run.ok) throw refusal(d, "end the market", run.code, null);
    if (!a.sure) return { mark: r.plan.price.mark, capital: run.capital, pending: run.pending, money: !!answer.why?.money };
    const s = await sendOnce(d, run.plan);
    if ("signature" in s) return s;
    throw refusal(d, "end the market", s.code, s.error);
  } catch (e) { throw e instanceof NoAnswer ? new Error("The network did not answer, so nobody can say whether your position can still close. The market was not ended. Try again.") : e; }
}
