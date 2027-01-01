// @vitest-environment node
/**
 * Figures of the app against what the real programs do (review of 27 Dec, round 6). The order box's price, cost and room must be those of the program: right in front of a fill the servers send a Core
 * Refresh of the trader and of the vault, so the vault's money is counted after its unsettled result. Run with scripts/real.sh (needs LEAN_SDK and the program files).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, fundingCfg, readStake, simulateRefresh, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { SDK, deliver, realWorld } from "../engine/addons/real-world";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { readSeatView, type PoolRead } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { fillEvent } from "@/lib/engine/addons/seat/orders";
import { limitsOfSeat, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { limitsView, maxOrderQty, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { feesOf, poolResult, poolWorth } from "@/lib/engine/addons/views/pool-book";
import { readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, stakeNow } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";

const po = companions.poolOrders, U = 1_000_000n, HAS = 500_000n * U, abs = (v: bigint) => (v < 0n ? -v : v);
const dice = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** more of them by hand: R6_SEEDS=60 */
const SEEDS = Number(process.env.R6_SEEDS ?? 7);

async function world(money: bigint, funding = false, parts?: 3 | 4) {
  const { LaunchWorld } = await import(/* @vite-ignore */ `${SDK}/test/e2e/launch-world.ts`), was = LaunchWorld.prototype.launch;
  if (funding) LaunchWorld.prototype.launch = function (k: any, s: any, f: any, terms: any, relay: any) { return was.call(this, k, s, f, { ...terms, fundingCfg: FUNDING_CFG }, relay); };
  let s: any; try { s = await realWorld("user", 100n * U, money, parts); } finally { LaunchWorld.prototype.launch = was; }
  const { w, desk, x } = s, pool = x.keys, dex = await s.ctx.lean.client.getDex();
  Object.assign(s.conn, { getBalance: async () => 0 }); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); invalidateReads(); forgetScans();
  const mark = () => w.market(x.market).markPrice as bigint;
  const trader = async (amount: bigint) => {
    const wallet = Keypair.generate(), me = wallet.publicKey, key = Keypair.generate(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me); w.fund(me);
    w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [wallet]).must();
    const p = await planEnter({ ctx: s.ctx, pool, wallet: me, key: key.publicKey, amount }); expect((deliver(w, [wallet])(p.instructions, p.signers) as any).ok).toBe(true); w.tick(x, desk.price, 1n); invalidateReads();
    /** the seat and the pool's rules, of one answer and by both ways in which the page gets them */
    const look = async () => {
      invalidateReads(); let heard: PoolRead | null = null; const v = (await readSeatView(s.ctx, pool, me, undefined, (r) => { heard = r; }))!;
      return { v, held: heldOf(v), list: (await readLimitsInput(s.ctx, pool.cfg, v.seat.portfolio)).input, page: limitsOfSeat(s.ctx, { ...heard!, portfolio: v.core!.portfolio } as PoolRead)! };
    };
    const order = async (qty: bigint, buys: boolean, reduceOnly = false) => {
      const v = (await po.readSeat(s.conn, pool, me))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
      const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v.portfolio.toBase58() }); invalidateReads();
      return { ok: r.ok as boolean, code: r.code, fill: r.ok ? fillEvent(r.logs.split("\n")) : null };
    };
    const quote = (l: LimitsInput, held: bigint, buys: boolean, qty: bigint) => expectedFill({ limits: l, prices: [desk.price, desk.price, desk.price], mark: mark(), capUsd: desk.capUsd, held, buys, qty, feeBps: w.market(x.market).tradeFeeBps });
    return { me, look, order, quote, /** anybody settles this account alone */ settle: async () => w.send([po.fresh(pool, (await po.readSeat(s.conn, pool, me))!.portfolio)]) };
  };
  const walk = (to: bigint, most = 90) => {
    for (let i = 0; i < most && mark() !== to; i++) { const m = mark(), up = to > m, next = up ? (m * 10_060n) / 10_000n : (m * 9_940n) / 10_000n; w.warp(30n); w.post(x, up === next > to ? to : next); w.crank(x); }
    desk.price = mark(); invalidateReads(); return mark();
  };
  /** what the vault still has to settle, and whether the market can pay it */
  const vault = () => { const p = w.portfolio(pool.lpPortfolio) as Portfolio, r = simulateRefresh(p, new Map([[x.market.toBase58(), w.market(x.market)]]), w.slot); if (!r.ok) throw new Error("vault broke"); return { was: p.capital + p.totalLockedMm, is: r.portfolio.capital + r.portfolio.totalLockedMm, owed: r.portfolio.legs.reduce((a, l) => a + l.posPnl, 0n) }; };
  return { ...s, quote: dex.quoteMint as PublicKey, pool, mark, trader, walk, vault };
}
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!process.env.LEAN_SDK)("the price and the cost that the order box names are the chain's, with a result of the vault that is not settled", () => {
  it("the vault lost 225 $ that nobody has settled: a buy on the crowded side", async () => {
    const t = await world(10_000n * U), a = await t.trader(1_500n * U); expect((await a.order(9n * U, true)).ok).toBe(true);
    t.walk(125n * U, 200); const b = await t.trader(500n * U), v = t.vault(); expect(v.was - v.is).toBeGreaterThan(200n * U);
    const { v: before, list, page } = await b.look(); expect(list.lpEquity).toBe(v.is); expect(page.lpEquity).toBe(v.is);
    
    const own = getAssociatedTokenAddressSync(t.quote, t.x.creator.publicKey); t.w.send([createAssociatedTokenAccountIdempotentInstruction(t.w.payer.publicKey, own, t.x.creator.publicKey, t.quote)]).must();
    expect((await readEnableChain(t.ctx, t.x.market, t.x.creator.publicKey)).lpEquity).toBe(v.is);
    const said = b.quote(list, 0n, true, 3n * U)!, r = await b.order(3n * U, true); expect(r.ok).toBe(true); expect(r.fill!.px).toBe(said.px);
    expect(abs(before.account.equity - (await b.look()).v.account.equity - said.usd)).toBeLessThan(10n);
  }, 120_000);

  it("random states, longs and shorts, gains and losses, with funding: price, cost and room", async () => {
    const seen = { loss: 0, paid: 0, unpaid: 0, first: 0, long: 0, short: 0, crowd: 0, turned: 0, room: 0 }, off: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const d = dice(seed * 7919), t = await world((8_000n + BigInt(Math.floor(d() * 30_000))) * U, seed % 2 === 0);
      const crew = [await t.trader(60_000n * U), await t.trader(60_000n * U), await t.trader(60_000n * U)];
      for (let step = 0; step < 14; step++) {
        const who = crew[Math.floor(d() * 3)]!, cap = limitsView((await who.look()).list), buys = d() < 0.5;
        if (step && d() < 0.55) t.walk((t.mark() * BigInt(Math.floor(10_000 + (d() - 0.5) * 1_600))) / 10_000n, 30);
        if (d() < 0.25) await crew[Math.floor(d() * 3)]!.settle(); // somebody settles alone: the market can pay the vault then
        const now = await who.look(), qty = (cap.capacityUnits * BigInt(1 + Math.floor(d() * 45))) / 100n + 1n;
        const said = who.quote(now.list, now.held, buys, qty), saidPage = who.quote(now.page, now.held, buys, qty), vault = t.vault(), at = `seed ${seed} step ${step} held ${now.held} ${buys ? "buy" : "sell"} ${qty} at ${t.mark()}`;
        if (said?.px !== saidPage?.px || said?.usd !== saidPage?.usd) off.push(`${at}: list ${said?.px} page ${saidPage?.px}`);
        // of a trader who holds a position the own refresh comes first: what the trader lost can be what pays the vault
        const mk = t.w.market(t.x.market), own = simulateRefresh(now.v.core!.portfolio, new Map([[t.x.market.toBase58(), mk]]), t.w.slot), alone = simulateRefresh(t.w.portfolio(t.pool.lpPortfolio), new Map([[t.x.market.toBase58(), mk]]), t.w.slot);
        const then = own.ok ? simulateRefresh(t.w.portfolio(t.pool.lpPortfolio), own.markets, t.w.slot) : own, first = then.ok && alone.ok && then.portfolio.capital + then.portfolio.totalLockedMm !== alone.portfolio.capital + alone.portfolio.totalLockedMm;
        const r = await who.order(qty, buys); if (!r.ok) { if (said && r.code !== 1025 && r.code !== 1031 && r.code !== 1051) off.push(`${at}: said ${said.px}, refused ${r.code}`); continue; }
        if (!said || !r.fill) { off.push(`${at}: filled at ${r.fill?.px}, nothing was said`); continue; }
        const after = await who.look(), cost = now.v.account.equity - after.v.account.equity;
        if (r.fill.px !== said.px || abs(cost - said.usd) > 20n) off.push(`${at}: price ${said.px} was ${r.fill.px}, cost ${said.usd} was ${cost}, vault ${vault.was} -> ${vault.is} owed ${vault.owed}`);
        if (!said.opens) continue;
        if (said.crowdBps > 0n) seen.crowd++; if (vault.is < vault.was) seen.loss++; if (vault.is > vault.was) seen.paid++; if (vault.owed > 0n) seen.unpaid++; if (first) seen.first++; seen[buys ? "long" : "short"]++; if (now.held !== 0n && (now.held > 0n) !== buys) seen.turned++;
      }
      // the room: the largest size goes, a hundredth more does not
      const f = await t.trader(100_000n * U), l = (await f.look()).list, buys = d() < 0.5, most = maxOrderQty({ ...l, taker: { signed: 0n, recSigned: 0n } }, { buys, equity: 90_000n * U });
      if (most > 1_000n) { const over = await f.order(most + most / 100n + 1n, buys), on = await f.order(most, buys); if (over.ok || !on.ok) off.push(`seed ${seed}: room ${most}, over ${over.ok} ${over.code}, on ${on.ok} ${on.code}`); else seen.room++; }
    }
    console.log("r6 random states", JSON.stringify(seen)); expect(off).toEqual([]);
    for (const k of ["loss", "paid", "unpaid", "first", "long", "short", "crowd", "turned", "room"] as const) expect(seen[k], k).toBeGreaterThan(0);
  }, 400_000 + SEEDS * 5_000);
});

describe.skipIf(!process.env.LEAN_SDK)("the vault's part of the fees is the creator's from the fill on", () => {
  it("the net stays the same when the fees are paid out", async () => {
    const PUT = 20_000n * U, t = await world(PUT, false, 4), a = await t.trader(3_000n * U);
    for (let i = 0; i < 6; i++) { expect((await a.order(20n * U, true)).ok).toBe(true); expect((await a.order(20n * U, false, true)).ok).toBe(true); }
    const figures = async () => {
      invalidateReads(); forgetScans(); const e = (await readEarnings(t.ctx, [t.x.record])).get(t.x.market.toBase58())!, book = (await readLiquidity(t.ctx, { cfgAddress: t.pool.cfg, wallet: t.x.creator.publicKey })).book!, worth = poolWorth(book);
      const { toYou, toVault } = feesOf(e); return { e, net: poolResult(worth, { put: PUT, taken: 0n }) + toYou + toVault };
    };
    const one = await figures(); expect(one.e.liquidityWaits).toBeGreaterThan(U);
    const p = await planClaim(t.ctx, { record: t.x.record, payer: t.x.creator.publicKey }); expect((deliver(t.w, [t.x.creator])(p.instructions, p.signers) as any).ok).toBe(true);
    const two = await figures(); expect(two.e.liquidityWaits).toBe(0n); expect(two.e.intoLiquidity).toBeGreaterThan(U); expect(abs(two.net - one.net)).toBeLessThan(10n);
  }, 120_000);
});

describe.skipIf(!process.env.LEAN_SDK)("the margin to open", () => {
  it("is what the program asks for: a hair less is refused (1025), that much goes", async () => {
    const t = await world(10_000n * U);
    const worth = 1_000n * U, probe = await t.trader(300n * U), l = (await probe.look()).list, need = limitsView(l).baseImrBps; expect(need).toBe(5_000n); expect(l.market.imBps).toBe(2_000n);
    expect((await probe.order(worth / 100n, true)).code).toBe(1025);
    // the fill's own cost comes off the money first: 1 % spread and the fee
    const near = await t.trader((worth * need) / 10_000n + 15n * U), q = near.quote((await near.look()).list, 0n, true, 5n * U)!; expect(q.crowdBps).toBe(0n);
    expect((await near.order(5n * U, true)).ok).toBe(true);
  }, 120_000);
});

describe.skipIf(!process.env.LEAN_SDK)("a stake that is on its way out", () => {
  it("is worth what will be paid, from the request on, whatever fees come in", async () => {
    const t = await world(20_000n * U, false, 4), who = Keypair.generate(), me = who.publicKey, ata = getAssociatedTokenAddressSync(t.quote, me); t.w.fund(me);
    t.w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, t.quote), createTransferInstruction(t.w.tokenAccount(me, 5_000n * U), ata, me, 5_000n * U)], [who]).must();
    const go = async (p: { instructions: unknown[]; signers: unknown[] }) => { expect((deliver(t.w, [who, t.x.creator])(p.instructions, p.signers) as any).ok).toBe(true); invalidateReads(); };
    const add = await planBufferAdd(t.ctx, { market: t.x.market, owner: me, amount: 500n * U }), receipt = (add.signers[0] as Keypair).publicKey; await go(add);
    const d = t.ctx.lean.deployment, stake = async () => (await readStake(t.conn, { core: d.programs.percolator, dex: d.dex, insuranceModule: d.programs.insuranceModule }, receipt)).stake, one = await stake(); expect(stakeNow(one)).toBe(one.worth);
    await go(await planBufferAsk(t.ctx, { receipt, owner: me }));
    const a = await t.trader(3_000n * U); for (let i = 0; i < 12; i++) { expect((await a.order(25n * U, true)).ok).toBe(true); expect((await a.order(25n * U, false, true)).ok).toBe(true); }
    await go(await planClaim(t.ctx, { record: t.x.record, payer: t.x.creator.publicKey }));
    const two = await stake(), waits = bufferState(two), said = stakeNow(two); expect(waits.at).toBe("waiting"); expect(two.worth - said).toBeGreaterThan(U); expect((waits as { gainLeft?: bigint }).gainLeft).toBe(two.worth - said);
    t.w.warp(4_600n); invalidateReads(); const three = await stake(); expect(bufferState(three).at).toBe("ready"); expect(stakeNow(three)).toBe(said);
    const before = t.w.tokens(ata) as bigint; await go(await planBufferTake(t.ctx, { receipt, owner: me })); expect((t.w.tokens(ata) as bigint) - before).toBe(said);
  }, 120_000);
});
