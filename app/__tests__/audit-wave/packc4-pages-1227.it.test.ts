// @vitest-environment node
/** Third review of pack C on the REAL programs: what a page says an order costs, what it offers, and whose money a vault's money is. How to run: scripts/real.sh, see way-out-walk.it.test.ts */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import nacl from "tweetnacl";
import { STATUS, companions, resolveMarket, startWindDown } from "@percolator/lean";
import { afterOrder } from "@/lib/engine/after-order";
import { planBufferAdd } from "@/lib/engine/addons/buffer";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { largestOpen, largestPart, opening, qtyForPart, type Lever } from "@/lib/engine/addons/seat/leverage";
import { planClear, planEnter } from "@/lib/engine/addons/seat/plans";
import { closeLine, readSeatView } from "@/lib/engine/addons/seat/read";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import { planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { moneyInOut, paidIn, poolResult, poolWorth, type MoneyEvent } from "@/lib/engine/addons/views/pool-book";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const po = companions.poolOrders, PRICE = 100n * U, abs = (v: bigint) => (v < 0n ? -v : v);
async function world(pool: bigint, parts?: 4) {
  const s = await realWorld("user", PRICE, pool, parts), { w, x, desk, ctx } = s; Object.assign(s.conn, { getBalance: async () => 0 });
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const go = async (plan: EnginePlan | Promise<EnginePlan>, by: Keypair) => { const p = await plan, r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code?: unknown }; invalidateReads(); forgetScans(); expect(r.ok, `code ${r.code}`).toBe(true); return p; };
  const at = (k: PublicKey) => getAssociatedTokenAddressSync(w.mint.publicKey, k);
  const person = () => { const k = Keypair.generate(); w.fund(k.publicKey); w.send([createAssociatedTokenAccountIdempotentInstruction(k.publicKey, at(k.publicKey), k.publicKey, w.mint.publicKey), createTransferInstruction(w.tokenAccount(k.publicKey, 50_000n * U), at(k.publicKey), k.publicKey, 50_000n * U)], [k]).must(); return k; };
  const trader = () => {
    const wallet = person(), me = wallet.publicKey, key = Keypair.generate();
    const view = async () => { invalidateReads(); return readSeatView(ctx, x.keys, me); };
    return {
      wallet, view, put: async (amount: bigint) => { await go(planEnter({ ctx, pool: x.keys, wallet: me, key: key.publicKey, amount }), wallet); w.tick(x, desk.price, 1n); },
      limits: async () => (await readLimitsInput(ctx, x.keys.cfg, (await view())?.seat.portfolio)).input!,
      order: async (qty: bigint, buys: boolean, reduceOnly = false) => {
        const v = (await po.readSeat(s.conn, x.keys, me))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
        const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v.portfolio.toBase58() }) as { ok: boolean; code?: number; logs: string }; invalidateReads(); return r;
      },
    };
  };
  const mark = () => w.market(x.market).markPrice as bigint, vault = () => w.portfolio(x.keys.lpPortfolio), earnings = async () => { invalidateReads(); forgetScans(); return (await readEarnings(ctx, [x.record])).get(x.market.toBase58())!; };
  return { ...s, go, person, trader, mark, vault, earnings };
}
afterEach(() => { vi.restoreAllMocks(); __clearProofsForTest(); invalidateReads(); forgetScans(); });
const px = (logs: string) => po.fillEvent(logs.split("\n"))!.px;

describe.skipIf(!SDK)("what an order costs", () => {
  // held long, sold; what the program took on 27 Dec, written out
  it.each([["held 16, sells 32", 16n, 32n, 98_700_000n, 43_200_000n], ["held 10, sells 26", 10n, 26n, 98_630_000n, 37_220_000n], ["held 2, sells 18", 2n, 18n, 98_460_000n, 29_320_000n], ["control, held 10, sells 14: that side is not half full", 10n, 14n, 99_000_000n, 14_400_000n], ["control, held nothing, sells 16", 0n, 16n, 98_400_000n, 27_200_000n]] as const)("3: turning a position on a crowded side costs what the page says (%s)", async (_n, first, sells, fills, costs) => {
    const t = await world(10_000n * U), a = t.trader(); await a.put(4_000n * U); if (first) { expect((await a.order(first * U, true)).ok).toBe(true); t.w.tick(t.x, PRICE, 5n); }
    const v = (await a.view())!, limits = await a.limits(), m = t.w.market(t.x.market), c = expectedFill({ limits, prices: [PRICE, PRICE, PRICE], mark: t.mark(), capUsd: t.desk.capUsd, held: heldOf(v), buys: false, qty: sells * U, feeBps: 10n })!;
    const said = afterOrder({ held: heldOf(v), buys: false, qty: sells * U, px: c.px, mark: t.mark(), feeBps: c.feeBps, mmBps: closeLine({ imBps: m.imBps, mmBps: m.mmBps }, true), minMm: limits.market.minMm, imBps: m.imBps, equity: v.account.equity, others: false }).liq;
    const f = await a.order(sells * U, false); expect(f.ok).toBe(true); const n = (await a.view())!, liq = (n.account.positions[0] as unknown as { health?: { liqPrice?: bigint | null } }).health?.liqPrice;
    expect(px(f.logs)).toBe(fills); expect(v.account.equity - n.account.equity).toBe(costs); expect(c.px).toBe(fills); expect(c.usd).toBe(costs);
    expect(typeof said).toBe("bigint"); expect(typeof liq).toBe("bigint"); expect(abs((said as bigint) - liq!)).toBeLessThan(50_000n);
  }, 60_000);

  // the program counts the room and the margin at the market's own price; at the servers' lower one the side looks emptier and the money seems to carry more
  it.each([600n, 900n, 1_200n])("6: the largest short that $%i carries goes through while the price is falling and the side fills up", async (money) => {
    const t = await world(10_000n * U), b = t.trader(), a = t.trader(); await b.put(4_000n * U); expect((await b.order(8n * U, false)).ok).toBe(true); await a.put(money * U); t.desk.price = (PRICE * 9_910n) / 10_000n;
    const v = (await a.view())!, k = t.w.market(t.x.market), l: Lever = { limits: await a.limits(), mark: t.mark(), base: t.desk.price, capUsd: t.desk.capUsd, held: 0n, buys: false, feeBps: 10n, money: v.account.equity, room: k.maxOi - k.oiShort }, most = largestOpen(l), f = await a.order(most, false);
    expect(f.ok, `code ${f.code}`).toBe(true); expect(most).toBeGreaterThan(5n * U);
  }, 60_000);

  // the servers' price up to 0.9 % off the market's, two traders, with and without a limit of the token's own pools
  it.each([["a deep token", 99, null], ["a token whose own pools set the limit", 7, 1_800n]] as const)("6: every order the box offers near a full side goes through, at the price and cost it says (%s)", async (_n, start, cap) => {
    const t = await world(10_000n * U); if (cap) t.desk.capUsd = cap * U; let seed: number = start; const dice = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n; };
    const a = t.trader(), b = t.trader(), refused: unknown[] = [], wrong: unknown[] = []; let done = 0, turned = 0;
    for (let i = 0; i < 90; i++) {
      const who = dice(3) === 0 ? b : a; let v = await who.view(), held = v ? heldOf(v) : 0n; const m = t.mark(), now = (m * BigInt(10_000 + dice(181) - 90)) / 10_000n, buys = dice(2) === 0, adds = held === 0n || held > 0n === buys, pay = adds ? BigInt(20 + dice(400)) * U + BigInt(dice(100)) * 10_000n : 0n;
      if (pay) { t.desk.price = m; await who.put(pay); } t.desk.price = now; v = await who.view(); if (!v) continue; held = heldOf(v);
      const limits = await who.limits(), k = t.w.market(t.x.market), mark = k.markPrice as bigint, prices = [now, now, now], paid = v.account.capital + v.account.lockedMargin, money = v.account.equity < paid ? v.account.equity : paid, turns = adds ? 0n : abs(held);
      const l: Lever = { limits, mark, base: basePrice(prices, mark, buys), capUsd: t.desk.capUsd, held: adds ? abs(held) : 0n, turns, buys, feeBps: 10n, money, room: k.maxOi - (buys ? k.oiLong : k.oiShort) }, all = dice(3) === 0; let qty: bigint;
      if (adds) { const part = held === 0n ? money : pay, most = largestPart(l, part); qty = all ? most : qtyForPart(l, part, 1 + dice(10) / 10, most); if (!opening(l, qty, 0n)) continue; }
      else { const most = largestOpen(l), add = all ? most : (most * BigInt(dice(100))) / 100n; if (add < U / 10n) continue; qty = turns + add; }
      const c = expectedFill({ limits, prices, mark, capUsd: t.desk.capUsd, held, buys, qty, feeBps: 10n }); if (qty <= 0n || !c) continue;
      const f = await who.order(qty, buys), about = { i, held, buys, qty, now, mark }; if (!f.ok) { refused.push({ ...about, code: f.code }); continue; } done++; if (turns) turned++;
      // `usd` counts from the servers' price, the account is valued at the market's
      const took = v.account.equity - (await who.view())!.account.equity, told = c.usd - ((buys ? 1n : -1n) * (mark - now) * qty) / U; if (px(f.logs) !== c.px || abs(told - took) > 10n) wrong.push({ ...about, said: c.px, filled: px(f.logs), told, took });
      if (dice(4) === 0) { t.desk.price = mark; await who.order(po.ALL, held > 0n !== (qty > abs(held) && !adds), true); }
    }
    expect(refused).toEqual([]); expect(wrong).toEqual([]); expect(done).toBeGreaterThan(40); expect(turned).toBeGreaterThan(10);
  }, 120_000);
});

describe.skipIf(!SDK)("the creator's page", () => {
  /** a fill as the indexer keeps it: the program's own line about it (`EVT_FILL`: W, the most a side may hold, both sides) */
  const kept = (logs: string, qty: bigint, buys: boolean): MoneyEvent => { const g = logs.split("\n").flatMap((l) => { const v = /^Program log: (0x[0-9a-f]+(?:, 0x[0-9a-f]+){4})$/.exec(l.trim())?.[1]?.split(", ").map(BigInt); return v ? [v] : []; }).find((v) => v[0] === 152n)!; return { kind: "fill", subject: null, amount: `${qty}`, detail: { taker_buys: buys, fill_qty: `${qty}`, exec_price_e6: `${px(logs)}`, evt_gate: { w_after: `${g[1]}`, n_cap: `${g[2]}`, rc_long: `${g[3]}`, rc_short: `${g[4]}` } } }; };
  it("4: after a pay-out \"You put in\" is still what was put in, and the net is what the vault and the wallet got", async () => {
    const PUT = 20_000n * U, t = await world(PUT, 4), a = t.trader(), lp = t.x.keys.lpPortfolio.toBase58(), worth = () => poolWorth({ capital: t.vault().capital, lockedMm: t.vault().totalLockedMm, pendingPnl: 0n }); await a.put(3_000n * U);
    for (let i = 0; i < 5; i++) { expect((await a.order(20n * U, true)).ok).toBe(true); expect((await a.order(20n * U, false, true)).ok).toBe(true); } t.w.send([po.fresh(t.x.keys, t.x.keys.lpPortfolio)]);
    const before = await t.earnings(), had = worth(), creator = t.x.creator as Keypair; expect(before.liquidityWaits).toBeGreaterThan(0n); await t.go(planClaim(t.ctx, { record: t.x.record, payer: creator.publicKey }), creator);
    const e = await t.earnings(), into = worth() - had; expect(into).toBe(before.liquidityWaits); expect(e.intoLiquidity).toBe(into);
    // the pay-out's deposit as the indexer records it (70b2c3104, decode.ts `event`): an instruction inside one of the launcher's
    const rows: MoneyEvent[] = [{ kind: "collateral_deposit", subject: lp, amount: `${into}`, detail: { via_cpi: true, parent_program: t.ctx.dep.launcher!.program.toBase58() } }, { kind: "collateral_deposit", subject: lp, amount: `${PUT}`, detail: {} }];
    const io = moneyInOut(rows, lp, t.ctx.dep.launcher!.program.toBase58())!; expect(io).toEqual({ put: PUT, taken: 0n }); expect(poolResult(worth(), io) + e.claimed).toBe(worth() - PUT + before.claimable);
  }, 120_000);
  it("the spread and the size cost of a turned position, as the page adds them up, are what the vault got", async () => {
    const t = await world(10_000n * U), a = t.trader(); await a.put(4_000n * U); const rows: MoneyEvent[] = [{ kind: "market_created", subject: null, amount: null }]; let got = 0n;
    for (const [qty, buys] of [[16n * U, true], [32n * U, false]] as const) { const cfg = (await a.limits()).cfg, f = await a.order(qty, buys); expect(f.ok).toBe(true); got += (abs(px(f.logs) - PRICE) * qty) / U; rows.unshift(kept(f.logs, qty, buys)); expect(abs(paidIn(rows, cfg)! - got)).toBeLessThan(10n); }
  }, 60_000);
  it("a market that is settled: a claim pays the insurance fund its part too, and the vault what is said to wait for it", async () => {
    const t = await world(20_000n * U, 4), { w, x, ctx } = t, core = w.programs.percolator, creator = x.creator as Keypair, a = t.trader(), staker = t.person(); await a.put(3_000n * U);
    await t.go(planBufferAdd(ctx, { market: x.market, owner: staker.publicKey, amount: 500n * U }), staker); expect((await a.order(20n * U, true)).ok).toBe(true);
    const all = () => w.market(x.market).rewardAccrued as bigint, run = await t.earnings(); expect(run.liquidityWaits).toBe(all() - (all() * 2_000n) / 10_000n - 2n * ((all() * 1_600n) / 10_000n)); // it runs: the fund gets its 16 %
    w.warp(217_000n); w.send([startWindDown(core, { market: x.market })]).must(); await t.go(planClear({ ctx, pool: x.keys, wallet: a.wallet.publicKey }), a.wallet);
    const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }); await t.go(planLpWithdraw(ctx, { owner: creator.publicKey, st, amount: st.book!.capital }), creator); w.send([resolveMarket(core, { market: x.market })]).must(); expect([STATUS.ACTIVE, STATUS.WINDDOWN]).not.toContain(w.market(x.market).status);
    const e = await t.earnings(), vault = t.vault().capital, fund = w.market(x.market).buffer as bigint, waiting = all(); expect(e.claimable).toBeGreaterThan(0n); await t.go(planClaim(ctx, { record: x.record, payer: creator.publicKey }), creator);
    expect(waiting).toBeGreaterThan(0n); expect((w.market(x.market).buffer as bigint) - fund).toBe((waiting * 1_600n) / 10_000n); expect(t.vault().capital - vault).toBe(e.liquidityWaits); expect((await t.earnings()).claimed - e.claimed).toBe(e.claimable);
  }, 120_000);
});
