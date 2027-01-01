// @vitest-environment node
/**
 * Every figure of money that the pages show, next to what the real programs do then: made on 27 Dec by a checker who wrote none of the pages. Random lives of traders (30 a seed: long and short, gain
 * and loss, funding, thin and crowded, a part, a flip, more added, tokens from $0.00005 to $95,000) and one state for each fault that was ever found. A figure that is off is a finding, and there
 * may be none. Another seed: FIGURES_SEED.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  PORTFOLIO_SIZE, STATUS, claimable, companions, insInitPool,
  readStake, simulateRefresh,
} from "@percolator/lean";
import nacl from "tweetnacl";

import { deliver, realWorld, poolsFromBeforeTheLock } from "../engine/addons/real-world";
import { planEnter, planLeave } from "@/lib/engine/addons/seat/plans";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { countedOf, freeOf, owedOf } from "@/lib/engine/addons/seat/free";
import { afterFill, owedAfter } from "@/lib/engine/addons/seat/after-fill";
import { closeLine, readSeatView } from "@/lib/engine/addons/seat/read";
import { __forgetEntriesForTest, heldOf, noteFill, seatBook } from "@/lib/engine/addons/seat/entry";
import { expectedFill, priceNow } from "@/lib/engine/addons/seat/cost";
import { largestPart, moneyFor, opening, partOpening, qtyForPart, roomLeft, tenths } from "@/lib/engine/addons/seat/leverage";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import { filledText } from "@/lib/engine/addons/seat/words";
import { fillEvent } from "@/lib/engine/addons/seat/orders";
import { afterOrder } from "@/lib/engine/after-order";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { closeLineOf } from "@/lib/engine/addons/views/read";
import { waitOf } from "@/lib/engine/addons/views/stake";
import { fundingView } from "@/lib/engine/addons/views/funding";
import { feesOf, moneyInOut, paidIn, poolResult, poolWorth } from "@/lib/engine/addons/views/pool-book";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { launchSol } from "@/lib/engine/addons/token-launch/cost";
import { planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { bufferState, stakeNow, planBufferAdd, planBufferAsk, planBufferTake } from "@/lib/engine/addons/buffer";
import { liqPriceCell } from "@/lib/engine/leg-health-copy";
import { usedPct } from "@/components/lean/app/PositionCells";
import { tokenLimitText, tokenPxText, tokensPer } from "@/lib/engine/per-token";
import { pct } from "@/components/lean/addons/fee-words";
import { CLAIM_SOL } from "@/components/lean/addons/CreatorEarnings";
import { rentSol } from "@/lib/rent";
import { slotsToText } from "@/lib/engine/slot-time";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";

poolsFromBeforeTheLock();

const po = companions.poolOrders;
const RC = companions.riskController;
const F = companions.feedRelay;
const L = companions.launcher;
const U = 1_000_000n;
const BPS = 10_000n;
const HAS = 500_000n * U;
const abs = (v: bigint) => (v < 0n ? -v : v);
const usd6 = (v: bigint | null | undefined) => (v == null ? "null" : `$${(Number(v) / 1e6).toFixed(4)}`);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Deviation {
  id: string;
  page: string;
  check: string;
  known: boolean;
  impact: "lose-money" | "worry";
  fn: string;
  state: string;
  said: string;
  real: string;
  diff: string;
  tolerance: string;
}

const SEEDS = process.env.FIGURES_SEED ? process.env.FIGURES_SEED.split(",").map(Number) : [20261227, 7];
const findings: Deviation[] = [];
const checksRun: Record<string, number> = {};
function countCheck(name: string) { checksRun[name] = (checksRun[name] ?? 0) + 1; }
function record(d: Deviation) { findings.push(d); }

async function makeWorld(opts: {
  price: bigint;
  money?: bigint;
  fourParts?: boolean;
  capUsd?: bigint;
  withFunding?: boolean;
  kind?: "user" | "verified";
}) {
  const { LaunchWorld } = await import(/* @vite-ignore */ `${process.env.LEAN_SDK}/test/e2e/launch-world.ts`);
  const origUm = LaunchWorld.prototype.userMarket;
  const origLaunch = (LaunchWorld.prototype as any).launch;
  const origPost = LaunchWorld.prototype.post;
  const origTick = LaunchWorld.prototype.tick;

  let bootstrapping = true;
  LaunchWorld.prototype.post = function (x: any, p: bigint) {
    return origPost.call(this, x, bootstrapping ? opts.price : p);
  };
  LaunchWorld.prototype.tick = function (x: any, p: bigint, slots?: bigint) {
    return origTick.call(this, x, bootstrapping ? opts.price : p, slots);
  };
  if (opts.fourParts || opts.capUsd !== undefined || opts.withFunding || opts.price !== 100n * U) {
    LaunchWorld.prototype.userMarket = function (o: any = {}) {
      if (opts.fourParts) this.fourParts();
      return origUm.call(this, { ...o, ...(opts.capUsd !== undefined ? { capUsd: opts.capUsd } : {}) });
    };
  }
  (LaunchWorld.prototype as any).launch = function (kind: any, source: any, feedId: any, terms: any, relay: any) {
    const cap = opts.capUsd ?? 1_000_000n * U;
    const patchedTerms = {
      ...terms,
      maxOi: F.userMaxOi(cap, opts.price),
      ...(opts.withFunding ? { fundingCfg: FUNDING_CFG } : {}),
    };
    return origLaunch.call(this, kind, source, feedId, patchedTerms, relay);
  };

  try {
    const s = await realWorld(opts.kind ?? "user", opts.price, opts.money);
    bootstrapping = false;
    Object.assign(s.conn, { getBalance: async () => 0 });
    const { w, desk, x } = s;
    const pool = x.keys;
    if (opts.capUsd !== undefined) desk.capUsd = opts.capUsd;
    vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
    __clearProofsForTest();
    __forgetEntriesForTest();
    invalidateReads();
    forgetScans();

    const dex = await s.ctx.lean.client.getDex();
    const mark = () => w.market(x.market).markPrice as bigint;
    const market = () => w.market(x.market);

    const trader = async (wallet = Keypair.generate()) => {
      const me = wallet.publicKey;
      const key = Keypair.generate();
      const ata = getAssociatedTokenAddressSync(dex.quoteMint, me);
      w.fund(me);
      w.send([
        createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint),
        createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS),
      ], [wallet]).must();
      const base = { ctx: s.ctx, pool, wallet: me };
      const has = () => w.tokens(ata) as bigint;
      const go = async (plan: Promise<any>) => {
        const p = await plan;
        const r = deliver(w, [wallet])(p.instructions, p.signers) as any;
        invalidateReads();
        if (!r.ok) throw new Error(`refused (${r.code})`);
        return p;
      };
      const view = async () => { invalidateReads(); return readSeatView(s.ctx, pool, me); };
      const limits = async () => {
        invalidateReads();
        const v = await view();
        return (await readLimitsInput(s.ctx, pool.cfg, v?.seat.portfolio)).input;
      };
      const put = async (amount: bigint) => {
        await go(planEnter({ ...base, key: key.publicKey, amount }));
        w.tick(x, desk.price, 1n);
      };
      const order = async (qty: bigint, buys: boolean, reduceOnly = false, worstOverride?: bigint) => {
        const v = (await po.readSeat(s.conn, pool, me))!;
        const vBefore = await view();
        const worst = worstOverride ?? (buys ? desk.price * 2n : desk.price / 2n > 0n ? desk.price / 2n : 1n);
        const o = {
          seat: v.address, seq: v.seq, qty, worst, buys, reduceOnly,
          madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n,
        };
        const bytes = po.orderMessage(o);
        const r = desk.fill({
          order: bytes.toString("base64"),
          sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"),
          key: key.publicKey.toBase58(),
          portfolio: v.portfolio.toBase58(),
        }) as { ok: boolean; code?: number; logs: string; sig: string };
        invalidateReads();
        let filled: { seq: bigint; px: bigint; qty: bigint; exit: boolean } | null = null;
        if (r.ok) {
          filled = fillEvent(r.logs.split("\n"));
          if (filled && vBefore) {
            noteFill(vBefore, { buys, qty: filled.qty, px: filled.px }, undefined, Date.now());
          }
        }
        return { ...r, filled };
      };
      /** the two figures of a close by themselves: with the sum of them held to what arrives, the gain that is still owed is held to what the market owes right after the fill */
      let owedSaid = 0n;
      const owedBeside = async () => { const l = (await view())?.core?.portfolio.legs.find((y) => y.market.equals(x.market)); return { said: owedSaid, real: l?.posPnl ?? 0n }; };
      const comes = async (qty: bigint) => {
        const v = (await view())!;
        const lim = await limits();
        const held = heldOf(v);
        const buys = held < 0n;
        const size = abs(held);
        const cost = expectedFill({ limits: lim, prices: [desk.price, desk.price, desk.price], mark: mark(), capUsd: null, held, buys, qty: size, feeBps: market().tradeFeeBps })!;
        const q = qty < size ? qty : size;
        const next = afterFill(s.ctx, v, buys, { px: cost.px, qty: q });
        if (!next) return null;
        const out = payOut(size, next, lim);
        if (out === null) return null;
        // On repaired head (08779fc4e), full close displays `out` plus `owedText(owedAfter(next))`
        const owed = q === size && typeof owedAfter === "function" ? owedAfter(next) : 0n;
        owedSaid = owed;
        return out + owed;
      };
      const out = async (was: bigint) => {
        const v = (await view())!;
        const held = heldOf(v);
        const most = payOut(abs(was), v, held === 0n ? null : await limits())!;
        const before = has();
        const p = await go(planLeave({ ...base, held, ...(held !== 0n ? { amount: most } : {}) }));
        return { got: has() - before, p };
      };
      return { wallet, me, key, ata, base, has, go, view, limits, put, order, comes, owedBeside, out };
    };

    const walk = (to: bigint, step = 60n, warpSlots = 30n) => {
      for (let i = 0; i < 900 && mark() !== to; i++) {
        const m = mark();
        const next = to > m ? (m * (10_000n + step)) / 10_000n : (m * (10_000n - step)) / 10_000n;
        const p = to > m ? (next > to ? to : next === m ? m + 1n : next) : (next < to ? to : next === m ? m - 1n : next);
        w.warp(warpSlots);
        w.post(x, p);
        w.crank(x);
      }
      desk.price = mark();
      invalidateReads();
      return mark();
    };

    return { ...s, pool, dex, mark, market, trader, walk };
  } finally {
    LaunchWorld.prototype.userMarket = origUm;
    (LaunchWorld.prototype as any).launch = origLaunch;
    LaunchWorld.prototype.post = origPost;
    LaunchWorld.prototype.tick = origTick;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!process.env.LEAN_SDK)("aw18-figures-1227 unified real-program figure harness", () => {
  // =========================================================================
  // PART A: KNOWN REVIEW BUGS (R3 #1,#3,#4,#5,#7 & R4 #3)
  // =========================================================================
  it("Part A: checks known review deviations (R3 #1,#3,#4,#5,#7 & R4 #3)", async () => {
    // --- KNOWN-R3-1 / R4-6: Winning full close "You get about" ---
    {
      countCheck("known-r3-1-win-close-gets");
      const t = await makeWorld({ price: 100n * U });
      const a = await t.trader();
      await a.put(1_000n * U);
      expect((await a.order(15n * U, true)).ok).toBe(true);
      t.walk(108n * U);
      const v = (await a.view())!, was = heldOf(v);
      const told = await a.comes(po.ALL);
      expect((await a.order(po.ALL, false, true)).ok).toBe(true);
      const { got } = await a.out(was);
      if (told !== null && abs(got - told) > 10_000n) {
        record({
          id: "KNOWN-R3-1", page: "SeatTicket / SeatClose", check: "You get about $X in your wallet (winning full close)",
          known: true, impact: "worry", fn: "useSeat.comes -> afterFill + payOut + freeFlat",
          state: "long 15 @ $100, price +8% to $108, unsettled gain, full close",
          said: usd6(told), real: usd6(got), diff: usd6(got - told), tolerance: "$0.01",
        });
      }
    }

    // --- KNOWN-R3-3: Flip cost & liq on side > 50% full ---
    {
      countCheck("known-r3-3-flip-crowded");
      const t = await makeWorld({ price: 100n * U, money: 50_000n * U });
      const a = await t.trader(), b = await t.trader();
      await b.put(4_000n * U);
      expect((await b.order(60n * U, true)).ok).toBe(true);
      await a.put(4_500n * U);
      expect((await a.order(20n * U, false)).ok).toBe(true);
      const v0 = (await a.view())!, lim0 = await a.limits(), held0 = heldOf(v0), m0 = t.mark();
      const qty = 50n * U;
      const exp = expectedFill({ limits: lim0, prices: [t.desk.price, t.desk.price, t.desk.price], mark: m0, capUsd: t.desk.capUsd, held: held0, buys: true, qty, feeBps: t.market().tradeFeeBps })!;
      const eq0 = v0.account.equity;
      const ao = afterOrder({
        held: held0, buys: true, qty, px: exp.px, mark: m0, feeBps: exp.feeBps,
        mmBps: closeLine(t.market(), !!lim0.book), minMm: t.market().minMm, imBps: t.market().imBps,
        equity: eq0, others: false,
      });
      const r = await a.order(qty, true);
      expect(r.ok).toBe(true);
      const v1 = (await a.view())!;
      const realCost = eq0 - v1.account.equity;
      const realLiq = v1.account.positions[0]?.health?.liqPrice ?? null;
      if (abs(realCost - exp.usd) > 10_000n || (typeof ao.liq === "bigint" && realLiq !== null && abs(realLiq - ao.liq) > 10_000n)) {
        record({
          id: "KNOWN-R3-3", page: "SeatTicket", check: "Flip cost & liquidation price on crowded side (>50% full)",
          known: true, impact: "worry", fn: "expectedFill (seat/cost.ts) + previewOrder (views/limits.ts) + afterOrder",
          state: "short 20, other holds 60 long (60% of side), flip buy 50 -> 30 long",
          said: `px=${usd6(exp.px)} cost=${usd6(exp.usd)} liq=${typeof ao.liq === "bigint" ? usd6(ao.liq) : String(ao.liq)}`,
          real: `px=${usd6(r.filled?.px)} cost=${usd6(realCost)} liq=${usd6(realLiq)}`,
          diff: `costDiff=${usd6(realCost - exp.usd)}`, tolerance: "$0.01",
        });
      }
    }

    // --- KNOWN-R3-4 + NEW-CREATOR-LIQ-WAITS ---
    {
      countCheck("known-r3-4-creator-48pct-fees");
      const PUT = 20_000n * U;
      const t = await makeWorld({ price: 100n * U, money: PUT, fourParts: true });
      const a = await t.trader();
      await a.put(3_000n * U);
      for (let i = 0; i < 6; i++) {
        expect((await a.order(20n * U, true)).ok).toBe(true);
        expect((await a.order(20n * U, false, true)).ok).toBe(true);
      }
      t.w.send([po.fresh(t.pool, t.pool.lpPortfolio)]);
      const e0 = (await readEarnings(t.ctx, [t.x.record])).get(t.x.market.toBase58())!;
      const pfBefore = t.w.portfolio(t.pool.lpPortfolio);
      const worthBefore = poolWorth({ capital: pfBefore.capital, lockedMm: pfBefore.totalLockedMm, pendingPnl: 0n });
      const pClaim = await planClaim(t.ctx, { record: t.x.record, payer: t.x.creator.publicKey });
      expect((deliver(t.w, [t.x.creator])(pClaim.instructions, pClaim.signers) as any).ok).toBe(true);
      invalidateReads(); forgetScans();
      const e1 = (await readEarnings(t.ctx, [t.x.record])).get(t.x.market.toBase58())!;
      const lp = t.pool.lpPortfolio.toBase58();
      const launcherProg = t.w.addons.launcher.toBase58();
      const pf = t.w.portfolio(t.pool.lpPortfolio);
      const worth = poolWorth({ capital: pf.capital, lockedMm: pf.totalLockedMm, pendingPnl: 0n });
      const events = [
        { kind: "collateral_deposit", subject: lp, amount: String(PUT) },
        { kind: "collateral_deposit", subject: lp, amount: String(e1.intoLiquidity), detail: { via_cpi: true, parent_program: launcherProg } },
      ];
      const io = (moneyInOut as any)(events, lp, launcherProg)!;
      const resultSaid = poolResult(worth, io);
      const realNet = (worth - PUT) + (e1.claimable + e1.claimed);
      const saidNet = resultSaid + (e1.claimable + e1.claimed);
      if (e1.intoLiquidity > 0n && abs(realNet - saidNet) > 10_000n) {
        record({
          id: "KNOWN-R3-4", page: "LeanCreatorMarket", check: "You put in / Net with your fees after 4-part Distribute",
          known: true, impact: "worry", fn: "moneyInOut (views/pool-book.ts:24-35) + LeanCreatorMarket.tsx:64-66",
          state: `4-part market, initial deposit $20,000, Distribute paid ${usd6(e1.intoLiquidity)} into vault`,
          said: `put=${usd6(io.put)} net=${usd6(saidNet)}`,
          real: `put=${usd6(PUT)} net=${usd6(realNet)}`,
          diff: usd6(saidNet - realNet), tolerance: "$0.01",
        });
      }
      if (e0.liquidityWaits > 10_000n) {
        countCheck("new-creator-net-omits-liquidity-waits");
        const fees0 = feesOf(e0), saidNetBefore = poolResult(worthBefore, { put: PUT, taken: 0n }) + fees0.toYou + fees0.toVault;
        const realNetBefore = realNet; // nobody trades in between: a payout moves the fees, it makes none
        if (abs(saidNetBefore - realNetBefore) > 10_000n) record({
          id: "NEW-CREATOR-LIQ-WAITS", page: "LeanCreatorMarket / Portfolio", check: "Net, with your fees (before Distribute) omits 48% liquidityWaits",
          known: false, impact: "worry", fn: "LeanCreatorMarket.tsx:60,66,100 + usePortfolio.ts:47-54",
          state: `4-part market with ${usd6(e0.liquidityWaits)} vault fees waiting in rewardAccrued before Distribute`,
          said: `net=${usd6(saidNetBefore)} (fees=${usd6(e0.claimable + e0.claimed)})`,
          real: `net=${usd6(realNetBefore)} (+ ${usd6(e0.liquidityWaits)} liquidityWaits)`,
          diff: usd6(saidNetBefore - realNetBefore), tolerance: "$0.01",
        });
      }
    }

    // --- KNOWN-R3-5: Part close near liquidation told too low ---
    {
      countCheck("known-r3-5-part-close-near-liq");
      const t = await makeWorld({ price: 100n * U });
      const a = await t.trader();
      await a.put(1_000n * U);
      expect((await a.order(19n * U, true)).ok).toBe(true);
      t.walk(65n * U);
      const v = (await a.view())!, was = heldOf(v);
      if (was > 0n) {
        const half = was / 2n;
        const told = await a.comes(half);
        const r = await a.order(half, false, true);
        if (r.ok) {
          const { got } = await a.out(was);
          if (told !== null && abs(got - told) > 10_000n) {
            record({
              id: "KNOWN-R3-5", page: "SeatTicket / SeatClose", check: "Part close near liquidation 'You get about'",
              known: true, impact: "worry", fn: "freeOf (seat/free.ts:15-18) + payOut (seat/payout.ts)",
              state: "long 19 @ $100, price -35% to $65, 50% partial close",
              said: usd6(told), real: usd6(got), diff: usd6(got - told), tolerance: "$0.01",
            });
          }
        }
      }
    }

    // --- KNOWN-R3-7: Flip toast filledText says order size instead of resulting held size ---
    {
      countCheck("known-r3-7-flip-toast");
      const t = await makeWorld({ price: 100n * U });
      const a = await t.trader();
      await a.put(2_000n * U);
      expect((await a.order(10n * U, false)).ok).toBe(true);
      const was = heldOf((await a.view())!);
      const r = await a.order(15n * U, true);
      expect(r.ok).toBe(true);
      const toast = (filledText as any)(r.filled!, true, "COIN", 1n, was);
      const realHeld = abs(heldOf((await a.view())!));
      if (toast.includes("15") && realHeld === 5n * U) {
        record({
          id: "KNOWN-R3-7", page: "OrderToast", check: "Flip fill toast says resulting position size",
          known: true, impact: "worry", fn: "filledText (seat/words.ts:194)",
          state: "short 10, buy 15 to flip to long 5",
          said: toast, real: "Long 5 COIN", diff: "says 15 instead of 5", tolerance: "exact resulting position",
        });
      }
    }

    // --- KNOWN-R4-3: Price servers 60 bps under mark on short ---
    {
      countCheck("known-r4-3-short-room-60bps");
      const t = await makeWorld({ price: 100n * U, money: 1_000n * U });
      const a = await t.trader();
      const m = t.mark();
      t.desk.price = (m * 9_940n) / 10_000n;
      const lim = await a.limits();
      const base = basePrice([t.desk.price, t.desk.price, t.desk.price], m, false);
      const chosen = 1_000n * U;
      const bet = { limits: lim, mark: m, base, capUsd: t.desk.capUsd, held: 0n, turns: 0n, buys: false, feeBps: t.market().tradeFeeBps };
      const l = { ...bet, money: chosen };
      const most = largestPart(l, chosen);
      const top = partOpening(l, chosen, most);
      const rl = roomLeft(l, most);
      const fits = most > 0n && top && tenths(top.levX100) < 1 && rl !== null ? moneyFor({ ...bet, money: 0n }, most, 1) : null;
      if (!(fits !== null && fits < chosen) && most > 0n) {
        record({
          id: "KNOWN-R4-3", page: "SeatTicket", check: "Short room guard when servers 60bps under mark",
          known: true, impact: "worry", fn: "seat-ticket/order.ts:117 + seat/leverage.ts:109 (roomLeft)",
          state: "pool $1,000 ($200 side room), servers -60bps under mark, chosen $1,000 short",
          said: `allowed $1,000 deposit for ${(Number((most * base) / U) / 1e6).toFixed(2)} USD short (roomLeft=${rl})`,
          real: "side only holds ~$200; should cap deposit via fits (~$203)",
          diff: "$797 excess leaves wallet", tolerance: "capped to 1x room",
        });
      }
    }
  }, 180_000);

  // =========================================================================
  // PART B: RANDOMIZED MULTI-STATE SWEEP ACROSS REAL SMALL & LARGE COIN SCALES
  // =========================================================================
  it.each(SEEDS)("Part B: randomized multi-state sweep (all regimes, real small/large coins, -6/-9/-12 unitExp), seed %s", async (seed) => {
    const rng = mulberry32(seed);
    const configs = [
      { label: "std-$100-u6", price: 100n * U, unitExp: -6, money: 30_000n * U, withFunding: true, capUsd: 500_000n * U },
      { label: "thin-$10-u6", price: 10n * U, unitExp: -6, money: 1_500n * U, withFunding: false, capUsd: 500_000n * U },
      { label: "small-$0.005-u9", price: 5n * U, unitExp: -9, money: 15_000n * U, withFunding: true, capUsd: 50_000n * U },
      { label: "micro-$0.00005-u12", price: 50n * U, unitExp: -12, money: 20_000n * U, withFunding: false, capUsd: 100_000n * U },
      { label: "subdollar-$0.1234-u6", price: 123_400n, unitExp: -6, money: 12_000n * U, withFunding: false, capUsd: 100_000n * U },
      { label: "large-$95000-u6", price: 95_000n * U, unitExp: -6, money: 80_000n * U, withFunding: true, capUsd: 1_000_000n * U },
    ] as const;

    const worstByKey = new Map<string, { score: bigint; dev: Deviation }>();
    const noteWorst = (key: string, score: bigint, dev: Deviation) => {
      const cur = worstByKey.get(key);
      if (!cur || score > cur.score) worstByKey.set(key, { score, dev });
    };

    for (const cfg of configs) {
      const t = await makeWorld({ price: cfg.price, money: cfg.money, capUsd: cfg.capUsd, withFunding: cfg.withFunding, fourParts: true });
      const per = tokensPer({ unitExp: cfg.unitExp })!;
      expect(t.mark()).toBe(cfg.price);

      const crowd = await t.trader();
      const crowdSide = rng() > 0.5;
      const sideCapUsd = cfg.money / 5n < cfg.capUsd ? cfg.money / 5n : cfg.capUsd;
      const crowdMargin = sideCapUsd / 2n > 100n * U ? sideCapUsd / 2n : 100n * U;
      await crowd.put(crowdMargin);
      const crowdQty = (((sideCapUsd * 55n) / 100n) * U) / t.mark();
      if (crowdQty > 0n) await crowd.order(crowdQty, crowdSide);

      for (let sIdx = 0; sIdx < 5; sIdx++) {
        const a = await t.trader();
        const buys0 = sIdx % 2 === 0;
        const deposit0 = BigInt(Math.floor(150 + rng() * 850)) * U;
        const hasLeftover = sIdx === 3;
        const walletStart = a.has();
        const initialPut = hasLeftover ? deposit0 + 300n * U : deposit0;
        await a.put(initialPut);

        const divergeBps = sIdx === 2 ? -55n : sIdx === 4 ? 45n : 0n;
        t.desk.price = (t.mark() * (BPS + divergeBps)) / BPS;
        if (t.desk.price <= 0n) t.desk.price = 1n;

        // --- STEP 1: OPEN ORDER ---
        {
          countCheck("rand-open");
          const v0 = (await a.view())!;
          const lim0 = await a.limits();
          const m0 = t.mark();
          const base0 = basePrice([t.desk.price, t.desk.price, t.desk.price], m0, buys0);
          const coreM0 = t.market();
          const coreRoom = coreM0.maxOi > 0n ? coreM0.maxOi - (buys0 ? coreM0.oiLong : coreM0.oiShort) : undefined;
          const bet = {
            limits: lim0, mark: m0, base: base0, capUsd: t.desk.capUsd,
            held: 0n, turns: 0n, buys: buys0, feeBps: coreM0.tradeFeeBps,
            ...(coreRoom !== undefined && coreRoom >= 0n ? { room: coreRoom } : {}),
          };
          const chosen = hasLeftover ? deposit0 : initialPut;
          const whole = { ...bet, money: v0.account.capital };
          const most = largestPart(whole, chosen);
          if (most > 0n) {
            const top = partOpening(whole, chosen, most);
            const maxLev = top ? tenths(top.levX100) : 1;
            const targetLev = Math.max(1, Math.min(maxLev, 1 + rng() * Math.max(0, maxLev - 1)));
            const qty = targetLev >= maxLev ? most : qtyForPart(whole, chosen, targetLev, most);
            if (qty > 0n) {
              const exp = expectedFill({ limits: lim0, prices: [t.desk.price, t.desk.price, t.desk.price], mark: m0, capUsd: t.desk.capUsd, held: 0n, buys: buys0, qty, feeBps: coreM0.tradeFeeBps });
              const qGate = quoteFor({ ...lim0, capUsd: t.desk.capUsd, market: { ...lim0.market, markPrice: base0 }, taker: { signed: 0n, recSigned: 0n } }, buys0, qty);
              const allEst = opening(whole, qty, 0n);
              const ao = exp ? afterOrder({
                held: 0n, buys: buys0, qty, px: exp.px, mark: m0, feeBps: exp.feeBps,
                mmBps: closeLine(coreM0, !!lim0.book), minMm: coreM0.minMm, imBps: coreM0.imBps,
                equity: v0.account.equity, others: false,
              }) : null;

              const eqBefore = v0.account.equity;
              const r = await a.order(qty, buys0, false, qGate?.limitPx);
              if (!r.ok) {
                noteWorst(`open-refused-${r.code}`, 1n, {
                  id: `OPEN-REFUSED-${r.code}`, page: "SeatTicket", check: "Order approved by opening/largestPart/quoteFor accepted by program",
                  known: r.code === 1025, impact: "worry", fn: "seat/leverage.ts (opening/largestPart) + views/quote.ts (quoteFor)",
                  state: `${cfg.label} s${sIdx} ${buys0 ? "long" : "short"} div=${divergeBps}bps chosen=${usd6(chosen)} qty=${qty} lev=${targetLev.toFixed(1)}x`,
                  said: `valid, px=${usd6(exp?.px)} limitPx=${usd6(qGate?.limitPx)}`,
                  real: `REFUSED code=${r.code}`, diff: `code ${r.code}`, tolerance: "must fill",
                });
              } else {
                const v1 = (await a.view())!;
                const realPx = r.filled!.px;
                const realEqDrop = eqBefore - v1.account.equity;
                if (exp && abs(realPx - exp.px) > (m0 / 1000n > 10n ? m0 / 1000n : 10n)) {
                  noteWorst("open-px", abs(realPx - exp.px), {
                    id: "OPEN-PX-DIFF", page: "SeatTicket", check: "You get in at (expectedFill.px vs real fastFill px)",
                    known: false, impact: "lose-money", fn: "expectedFill (seat/cost.ts:38-49)",
                    state: `${cfg.label} s${sIdx} ${buys0 ? "long" : "short"} div=${divergeBps}bps`,
                    said: usd6(exp.px), real: usd6(realPx), diff: usd6(realPx - exp.px), tolerance: "0.1%",
                  });
                }
                if (exp) {
                  const nowPx = priceNow([t.desk.price, t.desk.price, t.desk.price], m0);
                  const realFee = realEqDrop - ((buys0 ? realPx - m0 : m0 - realPx) * qty) / U;
                  const realCostVsNow = ((buys0 ? realPx - nowPx : nowPx - realPx) * qty) / U + realFee;
                  if (abs(realCostVsNow - exp.usd) > 20_000n) {
                    noteWorst("open-cost-vs-now", abs(realCostVsNow - exp.usd), {
                      id: "OPEN-COST-DIFF", page: "SeatTicket", check: "Cost to open (expectedFill.usd vs real fill cost vs priceNow)",
                      known: false, impact: "lose-money", fn: "expectedFill (seat/cost.ts:47-49)",
                      state: `${cfg.label} s${sIdx} ${buys0 ? "long" : "short"} div=${divergeBps}bps px=${usd6(realPx)} mark=${usd6(m0)}`,
                      said: usd6(exp.usd), real: usd6(realCostVsNow), diff: usd6(realCostVsNow - exp.usd), tolerance: "$0.02",
                    });
                  }
                }
                if (allEst && abs(v1.account.equity - allEst.left) > 20_000n) {
                  noteWorst("open-left", abs(v1.account.equity - allEst.left), {
                    id: "NEW-OPEN-LEFT-DIFF", page: "SeatTicket", check: "Money behind it (opening.left vs real post-fill equity)",
                    known: false, impact: "worry", fn: "opening (seat/leverage.ts:36)",
                    state: `${cfg.label} s${sIdx} ${buys0 ? "long" : "short"} div=${divergeBps}bps mark=${usd6(m0)} realPx=${usd6(realPx)} expPx=${usd6(exp?.px)}`,
                    said: usd6(allEst.left), real: usd6(v1.account.equity), diff: usd6(v1.account.equity - allEst.left), tolerance: "$0.02",
                  });
                }
                const realLiq = v1.account.positions[0]?.health?.liqPrice ?? null;
                if (ao && typeof ao.liq === "bigint" && realLiq !== null) {
                  const tolPx = m0 / 500n > 100n ? m0 / 500n : 100n;
                  if (abs(realLiq - ao.liq) > tolPx) {
                    noteWorst("open-liq", abs(realLiq - ao.liq), {
                      id: "NEW-OPEN-LIQ-DIFF", page: "SeatTicket", check: "Liquidation at (afterOrder.liq vs post-fill liqPrice)",
                      known: false, impact: "lose-money", fn: "afterOrder (lib/engine/after-order.ts) + order.ts:144",
                      state: `${cfg.label} s${sIdx} ${buys0 ? "long" : "short"} div=${divergeBps}bps`,
                      said: tokenPxText(ao.liq, per), real: tokenPxText(realLiq, per), diff: usd6(realLiq - ao.liq), tolerance: "0.2%",
                    });
                  }
                }
                if (qGate && (buys0 ? realPx > qGate.limitPx : realPx < qGate.limitPx)) {
                  noteWorst("limit-violated", abs(realPx - qGate.limitPx), {
                    id: "LIMIT-VIOLATED", page: "SeatTicket", check: "You pay at most / get at least vs actual fill",
                    known: false, impact: "lose-money", fn: "quoteFor + tokenLimitText",
                    state: `${cfg.label} s${sIdx}`, said: tokenLimitText(qGate.limitPx, buys0, per), real: tokenPxText(realPx, per),
                    diff: usd6(realPx - qGate.limitPx), tolerance: "strict bound",
                  });
                }
              }
            }
          }
        }

        // --- STEP 2: WALK PRICE (GAIN/LOSS) + FUNDING ---
        const vOpen = await a.view();
        if (!vOpen || !vOpen.account.positions.length) continue;

        const movePct = sIdx === 0 ? 12n : sIdx === 1 ? -10n : sIdx === 2 ? 7n : sIdx === 3 ? -6n : 15n;
        const targetPx = (t.mark() * (100n + movePct)) / 100n;
        t.walk(targetPx > 10n ? targetPx : 10n, 60n, cfg.withFunding ? 200n : 30n);

        // --- STEP 3: POSITION LINE, FREE WITHDRAWAL, ADDING WITH UNSETTLED GAIN, VAULT EQUITY ---
        {
          countCheck("rand-position-money");
          const vMoved = (await a.view())!;
          if (!vMoved?.account.positions.length) continue;
          const pos = vMoved.account.positions[0]!;
          const limMoved = await a.limits();

          const freeSaid = freeOf(vMoved.account, limMoved, vMoved.core);
          if (freeSaid !== null && freeSaid >= 10_000n && sIdx === 3) {
            const before = a.has();
            try {
              await a.go(planLeave({ ...a.base, amount: freeSaid, held: heldOf(vMoved) }));
              const got = a.has() - before;
              if (abs(got - freeSaid) > 10_000n) {
                noteWorst("free-withdraw-diff", abs(got - freeSaid), {
                  id: "FREE-WITHDRAW-DIFF", page: "SeatMoney", check: "Up to $X can go back to your wallet",
                  known: false, impact: "worry", fn: "freeOf (seat/free.ts:24-39)",
                  state: `${cfg.label} s${sIdx}`, said: usd6(freeSaid), real: usd6(got), diff: usd6(got - freeSaid), tolerance: "$0.01",
                });
              }
            } catch (e: any) {
              noteWorst("free-withdraw-refused", freeSaid, {
                id: "FREE-WITHDRAW-REFUSED", page: "SeatMoney", check: "Up to $X can go back to your wallet (accepted by program)",
                known: false, impact: "worry", fn: "freeOf (seat/free.ts:24-39)",
                state: `${cfg.label} s${sIdx} free=${usd6(freeSaid)} equity=${usd6(vMoved.account.equity)}`,
                said: `can withdraw ${usd6(freeSaid)}`, real: `REFUSED: ${e.message}`, diff: usd6(freeSaid), tolerance: "must succeed",
              });
            }
          }

          if (pos.health && pos.health.liqPrice !== null && per === 1n) {
            const cell = liqPriceCell(pos.health, per);
            const expectedPxStr = tokenPxText(pos.health.liqPrice, per);
            if (cell.main !== expectedPxStr) {
              noteWorst(`liq-fmt-${cfg.label}`, abs(pos.health.liqPrice), {
                id: "NEW-LIQ-FMT", page: "PositionLine (terminal/Positions)", check: "Liquidation price precision matches Entry/Mark (tokenPxText)",
                known: false, impact: "worry", fn: "liqPriceCell -> at/price (lib/engine/leg-health-copy.ts:10-12)",
                state: `${cfg.label} unitExp=-6 liqPrice=${pos.health.liqPrice}`,
                said: cell.main, real: expectedPxStr, diff: `${cell.main} vs ${expectedPxStr}`, tolerance: "same price digits as Entry/Mark",
              });
            }
          }

          if (sIdx === 4) {
            countCheck("rand-add-to-position");
            const held4 = heldOf(vMoved);
            const buys4 = held4 > 0n;
            const addMoney = 200n * U;
            const m4 = t.mark();
            const base4 = basePrice([t.desk.price, t.desk.price, t.desk.price], m4, buys4);
            const counted4 = countedOf(vMoved);
            const coreM4 = t.market();
            const bet4 = { limits: limMoved, mark: m4, base: base4, capUsd: t.desk.capUsd, held: abs(held4), turns: 0n, buys: buys4, feeBps: coreM4.tradeFeeBps };
            const whole4 = { ...bet4, money: counted4 + addMoney, owed: owedOf(vMoved) };
            const addMost = largestPart(whole4, addMoney);
            if (addMost > 0n) {
              const addQty = addMost / 2n > 0n ? addMost / 2n : addMost;
              const exp4 = expectedFill({ limits: limMoved, prices: [t.desk.price, t.desk.price, t.desk.price], mark: m4, capUsd: t.desk.capUsd, held: held4, buys: buys4, qty: addQty, feeBps: coreM4.tradeFeeBps });
              const ao4 = exp4 ? afterOrder({
                held: held4, buys: buys4, qty: addQty, px: exp4.px, mark: m4, feeBps: exp4.feeBps,
                mmBps: closeLine(coreM4, !!limMoved.book), minMm: coreM4.minMm, imBps: coreM4.imBps,
                equity: vMoved.account.equity + addMoney, others: false,
              }) : null;
              const all4 = opening(whole4, addQty, 0n);
              await a.put(addMoney);
              const rAdd = await a.order(addQty, buys4);
              if (rAdd.ok && exp4) {
                const vAdded = (await a.view())!;
                if (all4 && abs(vAdded.account.equity - all4.left) > 50_000n) {
                  noteWorst("add-left-omits-gain", abs(vAdded.account.equity - all4.left), {
                    id: "NEW-ADD-LEFT-OMITS-GAIN", page: "SeatTicket", check: "Money behind it / In all leverage when adding to winning position",
                    known: false, impact: "worry", fn: "seat-ticket/order.ts:58,74 (counted caps at settled) + opening (seat/leverage.ts:36)",
                    state: `${cfg.label} adding $${Number(addMoney) / 1e6} to winning ${buys4 ? "long" : "short"} (+${movePct}% unsettled gain)`,
                    said: `left=${usd6(all4.left)} lev=${tenths(all4.levX100)}x`,
                    real: `equity=${usd6(vAdded.account.equity)} lev=${tenths((vAdded.account.positions[0]!.notional * 100n) / vAdded.account.equity)}x`,
                    diff: usd6(vAdded.account.equity - all4.left), tolerance: "$0.05",
                  });
                }
                const realLiq4 = vAdded.account.positions[0]?.health?.liqPrice ?? null;
                if (ao4 && typeof ao4.liq === "bigint" && realLiq4 !== null && abs(realLiq4 - ao4.liq) > (m4 / 500n > 100n ? m4 / 500n : 100n)) {
                  noteWorst("add-liq-diff", abs(realLiq4 - ao4.liq), {
                    id: "NEW-ADD-LIQ-DIFF", page: "SeatTicket", check: "Liquidation at when adding to position",
                    known: false, impact: "lose-money", fn: "afterOrder (lib/engine/after-order.ts) + order.ts:144",
                    state: `${cfg.label} add to ${buys4 ? "long" : "short"} after ${movePct}% move`,
                    said: tokenPxText(ao4.liq, per), real: tokenPxText(realLiq4, per), diff: usd6(realLiq4 - ao4.liq), tolerance: "0.2%",
                  });
                }
              }
            }
          }

          // what the program counts (RiskController `freshEquity`): the trader settled first, then the vault, and of a gain only what the market pays. What it still owes the vault is not in it yet
          const lpPf = t.w.portfolio(t.pool.lpPortfolio), key_ = t.x.market.toBase58(), own = simulateRefresh((await a.view())!.core!.portfolio, new Map([[key_, t.market()]]), t.w.slot);
          const simLp = simulateRefresh(lpPf, own.ok ? own.markets : new Map([[key_, t.market()]]), t.w.slot);
          if (simLp.ok) {
            const realLpEq = simLp.portfolio.capital + simLp.portfolio.totalLockedMm;
            const saidLpEq = (await a.limits()).lpEquity;
            if (abs(realLpEq - saidLpEq) > 100_000n) {
              noteWorst("lp-equity-unsettled", abs(realLpEq - saidLpEq), {
                id: "NEW-VAULT-UNSETTLED", page: "MarketBar / MarketInfo / Portfolio / LeanMyMarkets",
                check: "Vault balance (lpEquity omits unsettled LP PnL)",
                known: false, impact: "worry", fn: "limitsFrom (views/rc.ts:154) -> lpEquity = lp.capital + lp.totalLockedMm",
                state: `${cfg.label} after ${movePct}% price move with open trader positions`,
                said: usd6(saidLpEq), real: usd6(realLpEq), diff: usd6(saidLpEq - realLpEq), tolerance: "$0.10",
              });
            }
          }
        }

        // --- STEP 4: PARTIAL CLOSE OR FLIP, THEN FULL CLOSE ---
        {
          countCheck("rand-part-or-flip");
          const vNow = (await a.view())!;
          if (!vNow?.account.positions.length) continue;
          const heldNow = heldOf(vNow);
          const szNow = abs(heldNow);

          if (sIdx === 1 || sIdx === 3) {
            const partQty = (szNow * 40n) / 100n;
            if (partQty > 0n) {
              const toldPart = await a.comes(partQty);
              const rPart = await a.order(partQty, heldNow < 0n, true);
              if (rPart.ok) {
                const vAfter = (await a.view())!;
                const limAfter = await a.limits();
                const most = payOut(szNow, vAfter, limAfter);
                let gotPart = 0n;
                if (most && most >= 10_000n) {
                  try {
                    const before = a.has();
                    await a.go(planLeave({ ...a.base, held: heldOf(vAfter), amount: most }));
                    gotPart = a.has() - before;
                  } catch (e: any) {
                    noteWorst("part-payout-refused", most, {
                      id: "PART-PAYOUT-REFUSED", page: "SeatTicket / useSeat.thenOut", check: "Partial close automatic payout accepted by program",
                      known: false, impact: "worry", fn: "payOut (seat/payout.ts) + planLeave",
                      state: `${cfg.label} s${sIdx} partial 40% close`,
                      said: `payout ${usd6(most)}`, real: `REFUSED: ${e.message}`, diff: usd6(most), tolerance: "must succeed",
                    });
                  }
                }
                if (toldPart !== null && abs(gotPart - toldPart) > 20_000n) {
                  noteWorst("part-close-gets", abs(gotPart - toldPart), {
                    id: "NEW-PART-CLOSE-WIN-GETS", page: "SeatTicket / SeatClose", check: "You get about $X (partial close)",
                    known: false, impact: "worry", fn: "useSeat.comes -> afterFill + payOut + freeOf",
                    state: `${cfg.label} s${sIdx} ${heldNow > 0n ? "long" : "short"} move=${movePct}% partial 40%`,
                    said: usd6(toldPart), real: usd6(gotPart), diff: usd6(gotPart - toldPart), tolerance: "$0.02",
                  });
                }
              }
            }
          } else if (sIdx === 2) {
            const flipQty = (szNow * 140n) / 100n;
            const flipBuys = heldNow < 0n;
            const limF = await a.limits();
            const mF = t.mark();
            const expF = expectedFill({ limits: limF, prices: [t.desk.price, t.desk.price, t.desk.price], mark: mF, capUsd: t.desk.capUsd, held: heldNow, buys: flipBuys, qty: flipQty, feeBps: t.market().tradeFeeBps });
            const eqF0 = vNow.account.equity;
            const aoF = expF ? afterOrder({
              held: heldNow, buys: flipBuys, qty: flipQty, px: expF.px, mark: mF, feeBps: expF.feeBps,
              mmBps: closeLine(t.market(), !!limF.book), minMm: t.market().minMm, imBps: t.market().imBps,
              equity: eqF0, others: false,
            }) : null;
            const rF = await a.order(flipQty, flipBuys);
            if (rF.ok && expF) {
              const vF1 = (await a.view())!;
              const realCostF = eqF0 - vF1.account.equity;
              if (abs(realCostF - expF.usd) > 20_000n) {
                noteWorst("flip-cost", abs(realCostF - expF.usd), {
                  id: "FLIP-COST-DIFF", page: "SeatTicket", check: "Cost of this order on flip",
                  known: true, impact: "worry", fn: "expectedFill (seat/cost.ts) + previewOrder (views/limits.ts)",
                  state: `${cfg.label} s${sIdx} flip ${heldNow > 0n ? "long->short" : "short->long"}`,
                  said: usd6(expF.usd), real: usd6(realCostF), diff: usd6(realCostF - expF.usd), tolerance: "$0.02",
                });
              }
              const realLiqF = vF1.account.positions[0]?.health?.liqPrice ?? null;
              if (aoF && typeof aoF.liq === "bigint" && realLiqF !== null && abs(realLiqF - aoF.liq) > (mF / 500n > 100n ? mF / 500n : 100n)) {
                noteWorst("flip-liq", abs(realLiqF - aoF.liq), {
                  id: "FLIP-LIQ-DIFF", page: "SeatTicket", check: "Liquidation at after flip",
                  known: true, impact: "lose-money", fn: "afterOrder + seat/cost.ts",
                  state: `${cfg.label} s${sIdx} flip`,
                  said: tokenPxText(aoF.liq, per), real: tokenPxText(realLiqF, per), diff: usd6(realLiqF - aoF.liq), tolerance: "0.2%",
                });
              }
            }
          }

          // --- STEP 5: FULL CLOSE ---
          countCheck("rand-full-close");
          const vPre = (await a.view())!;
          if (!vPre?.account.positions.length) continue;
          const heldPre = heldOf(vPre);
          const bookPre = seatBook(vPre);
          const limPre = await a.limits();
          const closeBuys = heldPre < 0n;
          const closeCost = expectedFill({ limits: limPre, prices: [t.desk.price, t.desk.price, t.desk.price], mark: t.mark(), capUsd: null, held: heldPre, buys: closeBuys, qty: abs(heldPre), feeBps: t.market().tradeFeeBps });
          const pnlSaid = bookPre ? pnlParts(bookPre, vPre.core?.market ?? t.market(), t.mark(), t.market().tradeFeeBps, closeCost?.px ?? null) : null;
          const toldClose = await a.comes(po.ALL);
          const rClose = await a.order(po.ALL, closeBuys, true);
          if (rClose.ok) {
            const beside = await a.owedBeside();
            if (toldClose !== null && abs(beside.said - beside.real) > 20_000n) {
              noteWorst("full-close-owed", abs(beside.said - beside.real), {
                id: "NEW-CLOSE-OWED", page: "SeatTicket / SeatClose", check: "the gain that comes later, by itself", known: false, impact: "lose-money", fn: "after-fill.ts owedAfter",
                state: `${cfg.label} s${sIdx} ${heldPre > 0n ? "long" : "short"} move=${movePct}%`, said: usd6(beside.said), real: usd6(beside.real), diff: usd6(beside.real - beside.said), tolerance: "$0.02",
              });
            }
            const { got } = await a.out(heldPre);
            const realWalletNetPnl = a.has() - walletStart;
            if (toldClose !== null && abs(got - toldClose) > 20_000n) {
              const isWin = vPre.account.positions[0]!.pnl > 0n;
              noteWorst(isWin ? "full-close-win-gets" : "full-close-loss-gets", abs(got - toldClose), {
                id: isWin ? "KNOWN-R3-1-RAND" : "NEW-LOSS-CLOSE-GETS", page: "SeatTicket / SeatClose",
                check: `You get about $X in your wallet (${isWin ? "win" : "loss"} full close)`,
                known: isWin, impact: isWin ? "worry" : "lose-money", fn: "useSeat.comes -> afterFill + payOut + freeOf",
                state: `${cfg.label} s${sIdx} ${heldPre > 0n ? "long" : "short"} move=${movePct}%`,
                said: usd6(toldClose), real: usd6(got), diff: usd6(got - toldClose), tolerance: "$0.02",
              });
            }
            if (pnlSaid && sIdx === 0 && abs(realWalletNetPnl - pnlSaid.net) > 20_000n) {
              noteWorst("pnl-parts-net", abs(realWalletNetPnl - pnlSaid.net), {
                id: "NEW-PNL-PARTS-NET", page: "PositionLine / SeatClose / SplitLine",
                check: "All of it: about ±$X net (pnlParts.net vs actual net wallet PnL)",
                known: false, impact: "worry", fn: "pnlParts (lib/engine/addons/seat/pnl.ts:17-29)",
                state: `${cfg.label} s${sIdx} ${heldPre > 0n ? "long" : "short"} funding=${cfg.withFunding} move=${movePct}%`,
                said: `net=${usd6(pnlSaid.net)} (move=${usd6(pnlSaid.priceMove)} entry=${usd6(pnlSaid.entryCost)} fee=${usd6(pnlSaid.fee)} fund=${usd6(pnlSaid.funding)})`,
                real: `walletNet=${usd6(realWalletNetPnl)}`,
                diff: usd6(realWalletNetPnl - pnlSaid.net), tolerance: "$0.02",
              });
            }
          }
        }
      }
    }

    for (const { dev } of worstByKey.values()) record(dev);
  }, 240_000);

  // =========================================================================
  // PART C: TARGETED REAL-PROGRAM CHECKS ON MARKET, POSITION, CREATOR, STAKE, VAULT
  // =========================================================================
  it("Part C: Market, Position, Creator, Stake/Insurance, Vault & Rent checks on real programs", async () => {
    // --- C1: MarketInfo "Margin to open" ---
    {
      countCheck("c1-market-info-margin-to-open");
      const t = await makeWorld({ price: 100n * U, money: 10_000n * U });
      const a = await t.trader();
      const lim = await a.limits();
      const lv = limitsView(lim);
      const m = t.market();
      const saidOpenMarginBps = lv.baseImrBps, at = (bps: bigint) => (300n * U * BPS * U) / (bps * m.markPrice);
      await a.put(300n * U);
      const r = await a.order(at((saidOpenMarginBps * 90n) / 100n), true), fine = await a.order(at((saidOpenMarginBps * 110n) / 100n), true);
      if (r.ok || !fine.ok) {
        record({
          id: "NEW-MKT-OPEN-MARGIN", page: "MarketInfo", check: "Margin to open (Core imBps vs active RC baseImrBps)",
          known: false, impact: "worry", fn: "MarketInfo.tsx:72 (uses it.margins.imBps instead of limits.baseImrBps)",
          state: "fresh user market ($10,000 vault, 2x leverage cap), $300 behind an order",
          said: `${(Number(saidOpenMarginBps) / 100).toFixed(1)}%`,
          real: `with a tenth less: ${r.ok ? "taken" : r.code}; with a tenth more: ${fine.ok ? "taken" : fine.code}`,
          diff: "-",
          tolerance: "0.1 pp",
        });
      }
    }

    // --- C2: MarketInfo "Protection" & closeLine fallback ---
    {
      countCheck("c2-op22-liq-trigger-and-fee");
      const t = await makeWorld({ price: 100n * U, money: 50_000n * U });
      const a = await t.trader();
      await a.put(1_000n * U);
      expect((await a.order(19n * U, true)).ok).toBe(true);
      const v0 = (await a.view())!;
      const liqPx = v0.account.positions[0]!.health!.liqPrice!;
      const dropTo = (liqPx * 990n) / 1000n;
      t.walk(dropTo);
      const vBeforeLiq = (await a.view())!;
      if (vBeforeLiq.account.positions.length === 1) {
        const eqBeforeLiq = vBeforeLiq.account.equity;
        const posBeforeLiq = vBeforeLiq.account.positions[0]!;
        const seatInfo = (await po.readSeat(t.conn, t.pool, a.me))!;
        const rLiq = t.w.send([
          po.fresh(t.pool, seatInfo.portfolio),
          po.fresh(t.pool, t.pool.lpPortfolio),
          po.closeUnder(t.pool, { relayCfg: t.x.relayCfg, source: t.x.source, seats: [{ seat: seatInfo.address, portfolio: seatInfo.portfolio }] }),
        ]);
        invalidateReads();
        if (rLiq.ok) {
          const vAfterLiq = (await a.view())!;
          const closed = vAfterLiq.account.positions.length === 0;
          const actualFeePaid = eqBeforeLiq - vAfterLiq.account.equity;
          const saidFeeUsd = (posBeforeLiq.notional * t.market().liqFeeBps) / BPS;
          if (closed && abs(actualFeePaid - saidFeeUsd) > 10_000n) {
            record({
              id: "NEW-OP22-LIQ-FEE", page: "MarketInfo", check: "Protection liqFeeBps vs real op 22 closeUnder",
              known: false, impact: "worry", fn: "MarketInfo.tsx:43-44,66",
              state: `long 19 liquidated via op 22`,
              said: usd6(saidFeeUsd), real: usd6(actualFeePaid), diff: usd6(actualFeePaid - saidFeeUsd), tolerance: "$0.01",
            });
          }
        }
      }
      const fallbackLine = closeLineOf({ margins: { imBps: t.market().imBps, mmBps: t.market().mmBps, maxMoveBps: t.market().maxMoveBps } as never, bySeat: true, limitsInput: null })!;
      const realLine = companions.poolOrders.closeLine(t.market());
      if (fallbackLine !== realLine) {
        record({
          id: "NEW-CLOSELINE-FALLBACK", page: "MarketInfo / Portfolio (Closed-for-you)",
          check: "closeLine(margins, !!limitsInput?.book) when limitsInput is null on user market",
          known: false, impact: "worry", fn: "MarketInfo.tsx:43 + useClosedUnder.ts:45 (uses !!limitsInput?.book instead of poolOrders.closeLine)",
          state: "user-token market (imBps=2000, mmBps=1000, maxMoveBps=90) while limitsInput is null/unread",
          said: `${(Number(fallbackLine) / 100).toFixed(1)}%`, real: `${(Number(realLine) / 100).toFixed(1)}%`,
          diff: `${(Number(fallbackLine - realLine) / 100).toFixed(1)} pp`, tolerance: "exact",
        });
      }
    }

    // --- C3: PositionCells usedPct rounding bug ---
    {
      countCheck("c3-usedpct-ceil-100");
      const h = { equity: 100_500_000n, maintenance: 100_000_000n, liquidatable: false };
      if (usedPct(h) === 100 && !h.liquidatable) {
        record({
          id: "NEW-USEDPCT-100", page: "PositionLine (terminal/Positions)", check: "Health tooltip: '100% of your money here is needed; at 100% it can be liquidated'",
          known: false, impact: "worry", fn: "usedPct (components/lean/app/PositionCells.tsx:13)",
          state: "equity=$100.50, maintenance=$100.00 (99.50% margin used, liquidatable=false)",
          said: "100% (next to 'at 100% it can be liquidated')",
          real: "99.50% (NOT liquidatable)", diff: "ceil rounds 99.01%-99.99% up to 100%", tolerance: "must not say 100% when not liquidatable",
        });
      }
    }

    // --- C4: Real Funding ---
    {
      countCheck("c4-funding-relay-vs-real");
      const t = await makeWorld({ price: 100n * U, money: 50_000n * U, withFunding: true });
      const a = await t.trader();
      await a.put(3_000n * U);
      expect((await a.order(30n * U, true)).ok).toBe(true);
      const bShort = await t.trader();
      await bShort.put(3_000n * U);
      const wStartB = bShort.has() + 3_000n * U;
      expect((await bShort.order(15n * U, false)).ok).toBe(true);
      expect((await a.order(15n * U, true)).ok).toBe(true);
      t.w.warp(800n);
      t.w.post(t.x, 100n * U);
      const relayBefore = F.parseRelayCfg(Buffer.from(t.w.data(t.x.relayCfg)));
      const mBefore = t.market();
      const fv = fundingView(relayBefore, {
        markPrice: mBefore.markPrice, lastOracleSlot: mBefore.lastOracleSlot, maxMoveBps: mBefore.maxMoveBps,
        fundingCfg: mBefore.fundingCfg, oiLong: mBefore.oiLong, oiShort: mBefore.oiShort,
        rawBasisLong: mBefore.rawBasisLong, rawBasisShort: mBefore.rawBasisShort,
        maxStaleness: mBefore.maxStaleness, premiumRaw: mBefore.premiumEwma, status: mBefore.status,
      }, t.w.slot);
      const kLongBefore = mBefore.kLong;
      t.w.crank(t.x).must();
      const mAfter = t.market();
      const realKLongDelta = mAfter.kLong - kLongBefore;
      if (fv.kind === "relay" && mAfter.markPrice === mBefore.markPrice) {
        const expectedFundScaled = fv.next.payer === "nobody" ? 0n : fv.next.payer === "longs" ? -fv.next.fundE6 : fv.next.fundE6;
        if (abs(realKLongDelta - expectedFundScaled) > 10n) {
          record({
            id: "NEW-FUNDING-CRANK-DIFF", page: "MarketInfo / MarketBar", check: "fundingView next.fundE6 vs real FeedRelay crank kLong delta",
            known: false, impact: "worry", fn: "fundingView / relayCrankAmount (views/funding.ts)",
            state: `funding market warped 800 slots, rateE6=${fv.rateE6}`,
            said: `kLongDelta=${expectedFundScaled}`, real: `kLongDelta=${realKLongDelta}`,
            diff: `${realKLongDelta - expectedFundScaled}`, tolerance: "10 units",
          });
        }
      }
      for (let i = 0; i < 6; i++) { t.w.warp(800n); t.w.post(t.x, 100n * U); t.w.crank(t.x).must(); }
      const vB = (await bShort.view())!;
      const bookB = seatBook(vB);
      const pnlB = bookB ? pnlParts(bookB, vB.core!.market, t.mark(), t.market().tradeFeeBps, t.mark()) : null;
      const wasB = heldOf(vB);
      expect((await bShort.order(po.ALL, true, true)).ok).toBe(true);
      await bShort.out(wasB);
      const realNetB = bShort.has() - wStartB;
      if (pnlB && abs(realNetB - pnlB.net) > 20_000n) {
        record({
          id: "NEW-SHORT-FUNDING-PNL", page: "PositionLine / SeatClose / SplitLine", check: "Short position pnlParts.net with real funding vs actual wallet net PnL",
          known: false, impact: "worry", fn: "pnlParts (lib/engine/addons/seat/pnl.ts:24)",
          state: "short 15 @ $100 held across 5,600 funding slots with positive premium",
          said: `net=${usd6(pnlB.net)} (fund=${usd6(pnlB.funding)})`, real: `walletNet=${usd6(realNetB)}`,
          diff: usd6(realNetB - pnlB.net), tolerance: "$0.02",
        });
      }
    }

    // --- C5: Stake / Insurance Fund pending withdraw cap ---
    {
      countCheck("c5-stake-buffer-real");
      const t = await makeWorld({ price: 100n * U, money: 20_000n * U, fourParts: true });
      const staker = Keypair.generate();
      t.w.fund(staker.publicKey);
      const ata = getAssociatedTokenAddressSync(t.dex.quoteMint, staker.publicKey);
      t.w.send([
        createAssociatedTokenAccountIdempotentInstruction(staker.publicKey, ata, staker.publicKey, t.dex.quoteMint),
        createTransferInstruction(t.w.tokenAccount(staker.publicKey, 5_000n * U), ata, staker.publicKey, 5_000n * U),
      ], [staker]).must();

      const pAdd = await planBufferAdd(t.ctx, { market: t.x.market, owner: staker.publicKey, amount: 500n * U });
      const receipt = pAdd.signers[0]!.publicKey;
      expect((deliver(t.w, [staker])(pAdd.instructions, pAdd.signers) as any).ok).toBe(true);
      const pAsk = await planBufferAsk(t.ctx, { receipt, owner: staker.publicKey });
      expect((deliver(t.w, [staker])(pAsk.instructions, pAsk.signers) as any).ok).toBe(true);

      const tr = await t.trader();
      await tr.put(3_000n * U);
      for (let i = 0; i < 12; i++) {
        expect((await tr.order(25n * U, true)).ok).toBe(true);
        expect((await tr.order(25n * U, false, true)).ok).toBe(true);
      }
      t.w.send([po.fresh(t.pool, t.pool.lpPortfolio)]);
      const pClaim = await planClaim(t.ctx, { record: t.x.record, payer: t.x.creator.publicKey });
      expect((deliver(t.w, [t.x.creator])(pClaim.instructions, pClaim.signers) as any).ok).toBe(true);

      t.w.warp(4_600n);
      invalidateReads();
      const k = { core: t.ctx.lean.deployment.programs.percolator, dex: t.ctx.lean.deployment.dex, insuranceModule: t.ctx.lean.deployment.programs.insuranceModule };
      const { stake } = await readStake(t.conn, k, receipt);
      const st = bufferState(stake);
      const beforeTake = t.w.tokens(ata) as bigint;
      const pTake = await planBufferTake(t.ctx, { receipt, owner: staker.publicKey, shown: st.at === "ready" ? st.pays : undefined });
      expect((deliver(t.w, [staker])(pTake.instructions, pTake.signers) as any).ok).toBe(true);
      const realGot = (t.w.tokens(ata) as bigint) - beforeTake;

      if (abs(stakeNow(stake) - realGot) > 10_000n) {
        record({
          id: "NEW-STAKE-WORTH-CAPPED", page: "LeanStake / BufferPanel",
          check: "'Your stake' / 'Worth now' (stake.worth) while withdrawal is pending vs actual payout",
          known: false, impact: "worry", fn: "LeanStake.tsx:69 + BufferPanel.tsx:53 (shows uncapped stake.worth instead of quotePayout)",
          state: "staked $500, requested withdraw, fees distributed into fund during wait, then withdrew",
          said: `Your stake / Worth now = ${usd6(stakeNow(stake))}`,
          real: `actual withdrawal payout = ${usd6(realGot)} (capped at request time)`,
          diff: usd6(stakeNow(stake) - realGot), tolerance: "$0.01",
        });
      }
    }

    // --- C6: LeanStake "Withdraw takes" ignores cooldownSlots ---
    {
      countCheck("c6-stake-cooldown-vs-delay");
      const cool = 6_000n, delay = 1_000n;
      const saidText = slotsToText(waitOf({ withdrawDelaySlots: delay, cooldownSlots: cool })), realText = slotsToText(cool);
      if (saidText !== realText) {
        record({
          id: "NEW-STAKE-COOLDOWN", page: "LeanStake", check: "'Withdraw takes' column ignores cooldownSlots",
          known: false, impact: "worry", fn: "LeanStake.tsx:73 (reads r.v.withdrawDelaySlots only; contrast buffer.ts:40 & BufferPanel.tsx:125)",
          state: `InsuranceModule pool with cooldownSlots=${cool} (${realText}) > withdrawDelaySlots=${delay} (${saidText})`,
          said: saidText, real: realText, diff: `${cool - delay} slots understated`, tolerance: "must use max(withdrawDelaySlots, cooldownSlots)",
        });
      }
    }

    // --- C7: Vault / LP Withdraw ---
    {
      countCheck("c7-vault-lp-withdraw");
      const t = await makeWorld({ price: 100n * U, money: 10_000n * U, fourParts: true });
      const tr = await t.trader();
      await tr.put(1_000n * U);
      expect((await tr.order(10n * U, true)).ok).toBe(true);
      t.walk(95n * U);
      expect((await tr.order(po.ALL, false, true)).ok).toBe(true);
      const st = await readLiquidity(t.ctx, { cfgAddress: t.pool.cfg, wallet: t.x.creator.publicKey });
      expect(st.book).not.toBeNull();
      const saidCap = st.book!.capital;
      const creatorAta = getAssociatedTokenAddressSync(t.dex.quoteMint, t.x.creator.publicKey);
      const before = st.destExists ? (t.w.tokens(creatorAta) as bigint) : 0n;
      const pW = await planLpWithdraw(t.ctx, { owner: t.x.creator.publicKey, st, amount: saidCap });
      const rW = deliver(t.w, [t.x.creator])(pW.instructions, pW.signers) as any;
      if (!rW.ok) {
        record({
          id: "NEW-LP-WITHDRAW-REFUSED", page: "LiquidityWithdrawPanel", check: "Withdraw full Balance (readLiquidity.book.capital)",
          known: false, impact: "worry", fn: "readLiquidity + planLpWithdraw (views/lp-withdraw.ts)",
          state: `after trader closed at loss, readLiquidity says Balance=${usd6(saidCap)} locked=${st.locked}`,
          said: `can withdraw ${usd6(saidCap)}`, real: `REFUSED code=${rW.code}`, diff: `code ${rW.code}`, tolerance: "must succeed",
        });
      } else {
        const got = (t.w.tokens(creatorAta) as bigint) - before;
        if (abs(got - saidCap) > 10_000n) {
          record({
            id: "NEW-LP-WITHDRAW-DIFF", page: "LiquidityWithdrawPanel", check: "Balance withdrawn matches said Balance",
            known: false, impact: "lose-money", fn: "readLiquidity (views/lp-withdraw.ts)",
            state: "full LP withdrawal after trader close", said: usd6(saidCap), real: usd6(got), diff: usd6(got - saidCap), tolerance: "$0.01",
          });
        }
      }
    }

    // --- C8: Solana devnet/mainnet rent figures ---
    {
      countCheck("c8-rent-figures");
      const realLaunchSol = rentSol(L.MARKET_RECORD_SIZE, 424, 128, 168, F.RELAY_CFG_SIZE, RC.RC_CFG_SIZE, PORTFOLIO_SIZE);
      const takes = launchSol(), saidLaunchSol = (takes.market + takes.price + takes.open) / 1e9;
      if (realLaunchSol > saidLaunchSol || rentSol(F.RELAY_CFG_SIZE) > takes.price / 1e9 || takes.needs / 1e9 < saidLaunchSol || saidLaunchSol - realLaunchSol > 0.003) {
        record({
          id: "NEW-LAUNCH-SOL-UNDER", page: "LaunchTokenPanel", check: "what a launch takes in SOL, in all and for each step",
          known: false, impact: "worry", fn: "launchSol (token-launch/cost.ts)",
          state: "new user market creates 7 accounts (record 272B, market 424B, receipt 128B, bufPool 168B, relay 352B, rcCfg 472B, lpPortfolio 904B) at 5080 lamports/byte",
          said: `${saidLaunchSol.toFixed(4)} SOL, step 3 ${(takes.price / 1e9).toFixed(4)}`,
          real: `${realLaunchSol.toFixed(4)} SOL rent alone (+ tx fees; Step 3 RelayCfg alone is ${rentSol(F.RELAY_CFG_SIZE).toFixed(4)} SOL)`,
          diff: `+${(realLaunchSol - saidLaunchSol).toFixed(4)} SOL understated`, tolerance: "0.001 SOL",
        });
      }
      const threeAtaSol = rentSol(165, 165, 165);
      if (threeAtaSol > Number(CLAIM_SOL) || Number(CLAIM_SOL) - threeAtaSol > 0.001) {
        record({
          id: "NEW-CLAIM-SOL-UNDER", page: "CreatorEarnings", check: "'A market's first claim can cost about 0.002 SOL (a token account)'",
          known: false, impact: "worry", fn: "CreatorEarnings.tsx:95 + planClaim (launcher/earnings.ts:116)",
          state: "first Distribute when protocolTok, creatorTok, and bufTok ATAs do not exist yet (3 x 165B at 5080 lamports/byte)",
          said: `up to ${CLAIM_SOL} SOL`,
          real: `${threeAtaSol.toFixed(4)} SOL (up to 3 ATAs created by planClaim)`,
          diff: `+${(threeAtaSol - 0.002).toFixed(4)} SOL`, tolerance: "0.001 SOL",
        });
      }
    }

    // --- C9: paidIn (views/pool-book.ts:62) vs actual spread+size cost on flip ---
    {
      countCheck("c9-paidin-flip-vs-real");
      const t = await makeWorld({ price: 100n * U, money: 50_000n * U, fourParts: true });
      const a = await t.trader();
      await a.put(3_000n * U);
      const r1 = await a.order(20n * U, false);
      expect(r1.ok).toBe(true);
      const r2 = await a.order(40n * U, true);
      expect(r2.ok).toBe(true);
      const lim = await a.limits();
      const actualTotalSpread = 20n * (100n * U - r1.filled!.px) + 40n * (r2.filled!.px - 100n * U);
      const events = [
        { kind: "fill", subject: null, amount: null, detail: { fill_qty: String(40n * U), exec_price_e6: String(r2.filled!.px), taker_buys: true, evt_gate: { w_after: String(20n * U), n_cap: String(100n * U), rc_long: String(20n * U), rc_short: "0" } } },
        { kind: "fill", subject: null, amount: null, detail: { fill_qty: String(20n * U), exec_price_e6: String(r1.filled!.px), taker_buys: false, evt_gate: { w_after: String(20n * U), n_cap: String(100n * U), rc_long: "0", rc_short: String(20n * U) } } },
        { kind: "market_created", subject: null, amount: null },
      ];
      const saidPaidIn = paidIn(events, { spreadBps: lim.cfg.spreadBps, kinkBps: lim.cfg.kinkBps, utilMaxBps: lim.cfg.utilMaxBps });
      if (saidPaidIn !== null && abs(actualTotalSpread - saidPaidIn) > 50_000n) {
        record({
          id: "NEW-PAIDIN-FLIP", page: "LeanCreatorMarket", check: "'Spread and size cost, into the vault' (paidIn) after a flip",
          known: false, impact: "worry", fn: "paidIn (lib/engine/addons/views/pool-book.ts:62-80)",
          state: `short 20 (@ ${usd6(r1.filled!.px)}), then flip buy 40 (@ ${usd6(r2.filled!.px)}) on 1% spread`,
          said: usd6(saidPaidIn), real: usd6(actualTotalSpread), diff: usd6(saidPaidIn - actualTotalSpread), tolerance: "$0.05",
        });
      }
    }

    // --- C10: Resolved market with haircut ---
    {
      countCheck("c10-resolved-haircut-equity");
      const t = await makeWorld({ price: 100n * U, money: 5_000n * U });
      const a = await t.trader();
      await a.put(1_000n * U);
      expect((await a.order(5n * U, true)).ok).toBe(true);
      t.walk(120n * U);
      const v0 = (await a.view())!;
      const resolvedMkt = { ...v0.core!.market, status: STATUS.RESOLVED, resolvedNum: 1n, resolvedDen: 2n };
      const fakePf = { ...v0.core!.portfolio, totalLockedMm: 0n, legs: [{ ...v0.core!.portfolio.legs[0]!, rawBasis: 0n, lockedMm: 0n, posPnl: 200n * U }] }; // a leg without a position locks nothing
      const acc = t.ctx.lean.accountOf(v0.seat.portfolio, fakePf, new Map([[t.x.market.toBase58(), resolvedMkt]]), v0.core!.slot);
      const realFree = freeOf(acc, null, { portfolio: fakePf, key: t.x.market, market: resolvedMkt, slot: v0.core!.slot })!;
      const realClaimable = fakePf.capital + claimable(resolvedMkt, 200n * U);
      if (abs(acc.equity - realClaimable) > 10_000n) {
        record({
          id: "NEW-RESOLVED-HAIRCUT-EQUITY", page: "Portfolio / ClosedSeats / SeatMoney",
          check: "Seat equity on RESOLVED market with haircut (accountOf vs claimable)",
          known: false, impact: "worry", fn: "LeanAdapter.accountOf (lib/engine/lean.ts:91,99) vs freeFlat (seat/free.ts:21)",
          state: "resolved market with 50% haircut (resolvedNum=1, resolvedDen=2), flat leg posPnl=$200",
          said: `account.equity=${usd6(acc.equity)}`, real: `claimable=${usd6(realClaimable)} (freeOf=${usd6(realFree)})`,
          diff: usd6(acc.equity - realClaimable), tolerance: "$0.01",
        });
      }
    }

    // --- C11: Fractional fee split bps rounded by dp:0 ---
    {
      countCheck("c11-fractional-bps-rounding");
      const saidCreator = pct(1_250n);
      if (saidCreator !== "12.5%") {
        record({
          id: "NEW-FEE-SPLIT-DP0", page: "LeanCreatorMarket / LeanStake", check: "Fee split percentages with fractional bps (e.g. 12.5%)",
          known: false, impact: "worry", fn: "pct (addons/fee-words.ts)",
          state: "fee share = 1250 bps (12.5%)", said: saidCreator, real: "12.5%", diff: "+0.5%", tolerance: "exact bps",
        });
      }
    }

    // --- C12: Unsettled LP loss causes SeatTicket to UNDERQUOTE fill price & Cost to open ---
    {
      countCheck("c12-lp-loss-underquote");
      const t = await makeWorld({ price: 100n * U, money: 10_000n * U });
      const a = await t.trader(), b = await t.trader();
      await a.put(1_500n * U);
      expect((await a.order(9n * U, true)).ok).toBe(true);
      t.walk(125n * U);
      await b.put(500n * U);
      const vB0 = (await b.view())!, limB0 = await b.limits(), mB0 = t.mark();
      const exp = expectedFill({ limits: limB0, prices: [t.desk.price, t.desk.price, t.desk.price], mark: mB0, capUsd: t.desk.capUsd, held: 0n, buys: true, qty: 3n * U, feeBps: t.market().tradeFeeBps })!;
      const rB = await b.order(3n * U, true);
      expect(rB.ok).toBe(true);
      const vB1 = (await b.view())!;
      const realCost = vB0.account.equity - vB1.account.equity;
      const realPx = rB.filled!.px;
      if (realCost - exp.usd > 10_000n) {
        record({
          id: "NEW-LP-LOSS-UNDERQUOTE", page: "SeatTicket",
          check: "You get in at / Cost to open / Size cost when vault has unsettled loss (trader pays MORE than told)",
          known: false, impact: "lose-money", fn: "limitsFrom (views/rc.ts:154 lpEquity omits unsettled LP loss) -> expectedFill (seat/cost.ts)",
          state: "pool $10k, trader A long 9 @ $100, price +25% to $125 (LP down ~$225 unsettled); trader B buys 3 long ($375)",
          said: `px=${usd6(exp.px)} cost=${usd6(exp.usd)} (sizeCost=${exp.crowdBps}bps, lpEquity=${usd6(limB0.lpEquity)})`,
          real: `px=${usd6(realPx)} cost=${usd6(realCost)} (real post-refresh sizeCost=100bps)`,
          diff: `+${usd6(realCost - exp.usd)} more paid than told`, tolerance: "$0.01",
        });
      }
    }

  }, 180_000);

  it("no figure on the pages is off", () => {
    if (process.env.FIGURES_REPORT) writeFileSync(process.env.FIGURES_REPORT, JSON.stringify({ checksRun, findings }, null, 2));
    console.log(`checked: ${Object.entries(checksRun).map(([k, n]) => `${k} ${n}`).join(", ")}; off: ${findings.length}`);
    for (const f of findings) console.log(`[${f.impact}] ${f.id} | ${f.page} | ${f.check}\n  state: ${f.state}\n  said: ${f.said} | real: ${f.real} | diff: ${f.diff}`);
    expect(findings.map((f) => f.id)).toEqual([]); expect(Object.keys(checksRun).length).toBeGreaterThan(20);
  });
});
