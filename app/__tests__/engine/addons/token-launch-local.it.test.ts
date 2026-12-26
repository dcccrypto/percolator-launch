// @vitest-environment node
/**
 * "I have a token" to "it trades", through the app's own registrar and flows, against the REAL programs on a local chain with real price pushers that read mainnet pools (read only).
 * Needs the stack, three pushers and the keeper to be running:
 *   LEAN_LOCAL_RPC=http://127.0.0.1:24700 LEAN_LOCAL_MANIFEST=<stack-manifest.public.json> LEAN_LOCAL_FUNDER=<key file> LEAN_LOCAL_FEED_ADMIN=<key file> [TOKENS=<mint,mint>] npx vitest run __tests__/engine/addons/token-launch-local.it.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DEFAULT_BUFFER, launchTokenFlow, readTokenLaunch, U, unfinishedHere, type TokenLaunchDeps } from "@/lib/engine/addons/token-launch";
import { depositFlow } from "@/lib/engine/flows";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { closeRcPositionFlow, rcTradeFlow, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { runPlan } from "@/lib/engine/addons/context";
import type { EnginePlan } from "@/lib/engine/types";
import { bySeat, readPool, readSeatView, type SeatView } from "@/lib/engine/addons/seat/read";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { __forgetEntriesForTest, lookBack, noteFill, seatEntry } from "@/lib/engine/addons/seat/entry";
import { freeOf, mustStay } from "@/lib/engine/addons/seat/free";
import { askOver } from "@/lib/engine/addons/seat/way-out";
import { planAskClose, planDropClose, planEnter, planLeave, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { ALL, deriveSeat } from "@/lib/engine/addons/seat/orders";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { closeAll, seatOrder, type Wish } from "@/lib/engine/addons/seat/flow";
import { Lane, basePrice } from "@/lib/engine/addons/seat/servers";
import { leverRange, qtyForLever, type Lever } from "@/lib/engine/addons/seat/leverage";
import type { TradeKey } from "@/lib/engine/addons/seat/keys";
import nacl from "tweetnacl";
import WebSocket from "ws";
import { parseMarket, readRiskCfg } from "@percolator/lean";
import { invalidateReads } from "@/lib/engine/poll";
import { HERE, later, localChain, say, type LocalChain } from "./local-chain";

const NEET = "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump";
const TOKENS = (process.env.TOKENS ?? NEET).split(",");
const ORDERS = (process.env.LEAN_LOCAL_ORDERS ?? "ws://127.0.0.1:24751,ws://127.0.0.1:24752,ws://127.0.0.1:24753").split(",");

describe.skipIf(!HERE)("a market on any token, on real programs (local chain)", () => {
  let conn: Connection, ctx: AddonsContext, user: LocalChain["user"];
  beforeAll(async () => { ({ conn, ctx, user } = await localChain()); }, 60_000);

  const choices = { spreadBps: 150n, lpAmount: 1_000n * U, bufAmount: DEFAULT_BUFFER };
  /** an order as the page sends it; a price that is moving is waited for, like the page tells the user to */
  const order = async (d: TokenLaunchDeps, cfgAddress: PublicKey, buys: boolean, qty: bigint) => {
    for (let i = 1; ; i++) try { return await rcTradeFlow(d, { cfgAddress, buys, qty }); } catch (e) { if (i >= 8) throw e; say(`  not yet: ${(e as Error).message.slice(0, 160)}`); await later(3_000); }
  };

  const cost = async (what: string, sig: string) => { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); say(`    ${what}: ${t!.meta!.computeUnitsConsumed} units, ${t!.transaction.message.serialize().length + 1 + 64 * t!.transaction.signatures.length} bytes`); };

  /** a trader in a pool with price servers: one approval, then orders without a wallet, the close without servers, and out with everything */
  async function seatJourney(cfg: PublicKey, price: bigint, qty: bigint) {
    const t = await user(1_000n * U), { pool } = await readPool(ctx, cfg), sol0 = await t.lamports(), tk = Keypair.generate();
    const key: TradeKey = { publicKey: tk.publicKey, kept: false, sign: async (m) => nacl.sign.detached(m, tk.secretKey) }, base = { ctx, pool, wallet: t.kp.publicKey };
    const lane = new Lane(ORDERS, (u) => new WebSocket(u) as never), td = { ...base, lane, keys: { get: async () => key, make: async () => key, put: async () => {}, drop: async () => {} } };
    const view = async () => { invalidateReads(); return (await readSeatView(ctx, pool, t.kp.publicKey))!; }, held = async () => (await view()).account.positions[0]?.size ?? 0n;
    const sendIt = async (what: string, plan: () => Promise<EnginePlan>) => { const r = await runPlan(t.d, what, plan); await cost(what, r.signature); };
    const shut = lane.open({ pool: cfg, seat: deriveSeat(pool.program, cfg, t.kp.publicKey)[0], portfolio: null }); let unwatch = () => {};
    try {
      for (let i = 0; lane.state(cfg).prices.length < 2 && i < 60; i++) await later(500);
      say(`  servers: ${JSON.stringify(lane.state(cfg), (_, v) => (typeof v === "bigint" ? `${v}` : v))}`);
      await sendIt("first trade's approval", () => planEnter({ ...base, key: key.publicKey, amount: 500n * U }));
      expect(t.approvals).toEqual([1]); expect(await t.bal()).toBe(500n * U);
      /** what the page shows from the fill alone is what the chain then says, to the atom while price and funding stand still; and the entry price can be found again from the chain alone */
      const sameAsChain = async (v: SeatView, buys: boolean, f: { px: bigint; qty: bigint }) => {
        const t1 = performance.now(), mine = afterFill(ctx, v, buys, f)!, took = performance.now() - t1; expect(mine).not.toBeNull(); noteFill(v, { ...f, buys });
        const real = await view(), ks = (x: SeatView) => { const m = x.core!.market; return `${m.markPrice}/${m.kLong}/${m.kShort}`; }, still = ks(real) === ks(v), a = mine.account, b = real.account;
        expect([mine.seat.seq, a.positions[0]?.side, a.positions[0]?.size]).toEqual([real.seat.seq, b.positions[0]?.side, b.positions[0]?.size]);
        say(`    from the fill in ${took.toFixed(1)} ms: worth ${a.equity} / chain ${b.equity}, free ${a.capital} / ${b.capital}, liquidation ${a.positions[0]?.health?.liqPrice} / ${b.positions[0]?.health?.liqPrice}, ${still ? "price and funding stood still" : "price or funding moved in between"}`);
        // the gain of what was closed is free on the chain at once when the pool's loss is booked in the same trade, which the page cannot know: until the next read it then says less, never more, and by no more than that gain
        const due = a.positions[0] ? a.positions[0].bookedPnl : a.equity - a.capital, booked = b.capital > a.capital && b.capital - a.capital <= due ? b.capital : a.capital;
        if (still) expect([a.equity, booked, a.lockedMargin, a.totalMaintenanceMargin, a.positions[0]?.health?.liqPrice]).toEqual([b.equity, b.capital, b.lockedMargin, b.totalMaintenanceMargin, b.positions[0]?.health?.liqPrice]);
        const entry = seatEntry(real); if (b.positions[0]) expect(entry).not.toBeNull();
        __forgetEntriesForTest(real.address.toBase58()); let found = false; const t2 = Date.now(); while (!(found = await lookBack(conn, pool.program, real)) && Date.now() - t2 < 8_000) await later(300); expect(found).toBe(true); expect(seatEntry(real)).toBe(entry); say(`    entry ${entry}, found again on the chain after ${Date.now() - t2} ms`);
      };
      // what the ticket says before the press is what the fill is, but for how far the prices moved in between: the servers' prices are looked at all the time
      const seen: bigint[] = [], watch = setInterval(() => seen.push(...lane.state(cfg).prices), 50); unwatch = () => clearInterval(watch);
      const expected = async (v: SeatView, w: Wish) => { const s = lane.state(cfg), p = v.account.positions[0], held = !p ? 0n : p.side === "long" ? p.size : -p.size, i = (await readLimitsInput(ctx, cfg, null)).input;
        seen.length = 0; return { e: expectedFill({ limits: i, prices: s.prices, mark: i.market.markPrice, capUsd: s.capUsd, held, buys: w.buys, qty: w.qty === ALL ? (held < 0n ? -held : held) : w.qty, feeBps: v.core?.market.tradeFeeBps ?? 0n }), mark: i.market.markPrice, prices: s.prices }; };
      const asShown = async (x: Awaited<ReturnType<typeof expected>>, w: Wish, f: { px: bigint }) => { const after = (await readLimitsInput(ctx, cfg, null)).input.market.markPrice /* the keeper can move it during an order */, e = x.e!; expect(e).not.toBeNull();
        const off = f.px > e.px ? f.px - e.px : e.px - f.px, span = () => { const all = [x.mark, after, ...x.prices, ...seen]; return all.reduce((a, b) => (b > a ? b : a)) - all.reduce((a, b) => (b < a ? b : a)); };
        // the servers sign at their newest price; this side can hear of it only after the fill
        for (let i = 0; i < 10 && off * 100n > span() * 104n + e.px / 100n + 200n; i++) await later(200);
        const moved = span(); say(`    shown ${e.px} (${e.totalBps} bps: spread ${e.spreadBps}, crowding ${e.crowdBps}, fee ${e.feeBps}), filled ${f.px}: ${(off * 10_000n) / e.px} bps apart, prices moved ${(moved * 10_000n) / e.now} bps`);
        expect(off * 100n).toBeLessThanOrEqual(moved * 104n + e.px / 100n + 200n); }; // to a basis point, the move itself carried through spread and crowding
      const trade = async (w: Wish) => { for (let i = 0; ; i++) { const v = await view(), shown = await expected(v, w), t0 = performance.now(); let ms = 0; const e = await seatOrder(td, { address: v.address, seat: v.seat }, w, (x) => { if (x.at === "filled") ms = performance.now() - t0; });
        if (e.kind === "filled") { say(`  ${w.buys ? "buy" : "sell"}${w.reduceOnly ? " (reduce)" : ""}: filled ${e.fill.qty} at ${e.fill.px} in ${Math.round(ms)} ms`); await asShown(shown, w, e.fill); await sameAsChain(v, w.buys, e.fill); return e.fill; } say(`  ${e.kind}: ${e.text}`); if (i >= 6) throw new Error(e.text); await later(3_000); } };
      const up = (price * 110n) / 100n, down = (price * 90n) / 100n;
      const f = await trade({ buys: true, qty, worst: up }); expect(f).toMatchObject({ qty, exit: false }); expect(await held()).toBe(qty);
      await trade({ buys: false, qty: qty / 4n, worst: down, reduceOnly: true }); expect(await held()).toBe(qty - qty / 4n);
      const out = await trade(closeAll(true, down)); expect(out.exit).toBe(true); expect(await held()).toBe(0n);
      // the size that the page allows is the size that the program takes: a fifth of the pool a side, whatever the wallet could carry
      const room = async () => { invalidateReads(); return limitsView((await readLimitsInput(ctx, cfg, null)).input).roomBuy; }, r0 = await room(); expect((r0 * price) / U).toBeGreaterThan(150n * U); expect((r0 * price) / U).toBeLessThan(250n * U);
      const over = await view(); await expect(seatOrder(td, { address: over.address, seat: over.seat }, { buys: true, qty: (r0 * 105n) / 100n, worst: up })).resolves.toMatchObject({ kind: "refused" });
      await trade({ buys: true, qty: (r0 * 97n) / 100n, worst: up }); say(`  room ${r0} contracts: 105 % refused, 97 % filled, left ${await room()}`); await trade(closeAll(true, down));
      await trade({ buys: false, qty, worst: down }); expect((await view()).account.positions[0].side).toBe("short");
      expect(t.approvals).toEqual([1]); // no wallet window since the first
      // the servers are not asked for this one
      await sendIt("ask for a close", () => planAskClose(base)); expect((await view()).seat.asked).toBe(true);
      const v = await view(); await expect(seatOrder(td, { address: v.address, seat: v.seat }, closeAll(false, up))).resolves.toMatchObject({ kind: "refused", why: "asked" });
      // as on the page: an ask that ran out, when the price servers skipped a turn or two, is asked again
      for (let i = 0; i < 60; i++) { const s = (await view()).seat; if (!s.asked) break; await later(3_000); if (askOver(s, BigInt(await conn.getSlot("confirmed")))) { await sendIt("ask again", () => planAskClose(base)); continue; } await runPlan(t.d, "finish the close", () => planSettleClose(base)).then((r) => cost("finish the close", r.signature)).catch((e) => say(`  not yet: ${(e as Error).message.slice(0, 120)}`)); }
      const settled = !(await view()).seat.asked; // looked at last, so that a close that never fills still shows whether the rest works
      if (!settled) { await sendIt("cancel the close", () => planDropClose(base)); await trade(closeAll(false, up)); }
      expect(await held()).toBe(0n);
      // beside a position the margin at the market's leverage has to stay: what the page calls free goes out, more is refused by the program itself (1025)
      {
        await trade({ buys: true, qty, worst: up }); const v = await view(), rules = (await readLimitsInput(ctx, cfg, null)).input, free = freeOf(v.account, rules)!;
        expect(free).toBeGreaterThan(0n); let more!: Awaited<ReturnType<typeof planLeave>>; await sendIt("withdraw free", async () => (more = await planLeave(base))); const w = await view(), left = w.account.equity, stay = mustStay(rules, w.account.positions[0].size);
        say(`  free ${free}: left ${left} behind a position that needs ${stay}`); expect(left).toBeGreaterThanOrEqual(stay); expect(left).toBeLessThan((stay * 103n) / 100n); await expect(planLeave({ ...base, amount: stay / 10n })).rejects.toThrow(/more than you can take out/);
        const ix = more.instructions.find((x) => x.programId.equals(pool.program) && x.data[0] === 13)!; ix.data.writeBigUInt64LE(stay / 10n, 8);
        await expect(runPlan(t.d, "too much", async () => more)).rejects.toThrow(/1025|leverage limit/); await trade(closeAll(true, down)); await sendIt("pay in again", () => planEnter({ ...base, amount: free }));
      }
      // the end of the leverage slider is an order that the program takes, on both sides: with $20 here the margin binds, not the room
      { const v = await view(); await sendIt("leave 20", () => planLeave({ ...base, amount: v.account.capital - 20n * U })); }
      for (const buys of [true, false]) {
        for (let i = 0; ; i++) {
          const v = await view(), s = lane.state(cfg), limits = (await readLimitsInput(ctx, cfg, null)).input, mark = limits.market.markPrice, settled = v.account.capital + v.account.lockedMargin;
          const l: Lever = { limits, mark, base: basePrice(s.prices, mark, buys), capUsd: s.capUsd, held: 0n, buys, money: v.account.equity < settled ? v.account.equity : settled, feeBps: v.core!.market.tradeFeeBps }, r = leverRange(l), half = qtyForLever(l, r.max / 2, r.most);
          // once only: the servers shut a seat out for a while whose orders keep failing on their own terms ("spoil")
          const over = i ? null : await seatOrder(td, { address: v.address, seat: v.seat }, { buys, qty: (r.most * 104n) / 100n, worst: buys ? up : down }); if (over) expect(over).toMatchObject({ kind: "refused" });
          const e = await seatOrder(td, { address: v.address, seat: v.seat }, { buys, qty: r.most, worst: buys ? up : down });
          say(`  ${buys ? "long" : "short"} with ${l.money}: slider to ${r.max}x = ${r.most} contracts (half: ${half}); 104 % ${over?.kind === "refused" ? over.why : "not tried again"}, the largest ${e.kind}`);
          if (e.kind !== "filled" && i < 5) { say(`    ${e.kind}: ${e.text}`); await later(3_000); continue; } // the price moved more than what is kept back
          expect(e.kind).toBe("filled"); const now = await view(), p = now.account.positions[0]!; expect(p.size).toBe(r.most);
          const lev = Number((p.size * now.core!.market.markPrice) / now.account.equity) / Number(U); expect(Math.abs(lev - r.max)).toBeLessThan(0.15); break;
        }
        await trade(closeAll(buys, buys ? down : up));
      }
      await sendIt("remove this device", () => planRemoveKey({ ...base, key: key.publicKey })); const w = await view(); await expect(seatOrder(td, { address: w.address, seat: w.seat }, { buys: true, qty, worst: up })).resolves.toMatchObject({ kind: "refused", why: "key" });
      await sendIt("withdraw all", () => planLeave(base)); expect(await readSeatView(ctx, pool, t.kp.publicKey)).toBeNull();
      const end = await t.bal(); say(`  out with ${end} of ${1_000n * U}; ${sol0 - await t.lamports()} lamports of fees in all`); expect(end > 980n * U && end <= 1_005n * U).toBe(true);
      expect(settled, "a close asked on the chain fills without the price servers").toBe(true);
    } finally { unwatch(); shut(); }
  }

  it.concurrent.each(TOKENS)("%s: launch in at most 2 approvals, trade, close, and nothing twice", async (mint) => {
    const u = await user(), sol0 = await u.lamports(), t0 = Date.now();
    const r = await launchTokenFlow(u.d, { mint, symbol: "T", choices });
    say(`launched ${r.market} in ${Date.now() - t0} ms, approvals ${JSON.stringify(u.approvals)}, ${sol0 - await u.lamports()} lamports, token ${mint}`);
    for (const [i, s] of r.signatures.slice(-4).entries()) await cost(["accounts", "market", "price", "open"][i]!, s);
    expect(u.approvals.at(-1)).toBe(4); expect(u.approvals.length).toBeLessThanOrEqual(2); // the feed's rent when it has none yet, then everything else
    const n = u.approvals.length;
    expect(u.stages).toEqual(["check", "feed", "market", "price", "open", "ready"]);
    expect(await u.bal()).toBe(3_800n * U);
    expect((await readTokenLaunch(ctx, u.kp.publicKey, new PublicKey(r.record))).stage).toBe("priced");
    expect(await unfinishedHere({ ctx, store: u.store, creator: u.kp.publicKey })).toEqual([]);
    // a second press on it changes nothing: no approval, no money
    expect((await launchTokenFlow(u.d, { mint, symbol: "T", choices, resume: new PublicKey(r.record) })).signatures).toEqual([]);
    expect(u.approvals).toHaveLength(n);

    invalidateReads();
    const market = new PublicKey(r.market), D = ctx.lean.deployment, rc = (await readRiskCfg(conn, { riskProgram: ctx.dep.risk!.program, core: D.programs.percolator, dex: D.dex, market, creator: u.kp.publicKey }))!;
    const price = parseMarket((await conn.getAccountInfo(market, "confirmed"))!.data).markPrice, qty = (100n * U * U) / price;
    if (bySeat(rc.cfg)) return seatJourney(rc.address, price, qty);
    const t = await user(), fd = { adapter: ctx.lean, connection: conn, wallet: t.wallet } as unknown as Parameters<typeof depositFlow>[0];
    await depositFlow(fd, 500n * U);
    const s1 = await order(t.d, rc.address, true, qty); say(`  bought for $100: ${s1.signature.slice(0, 12)}`);
    const s2 = await closeRcPositionFlow(t.d, { cfgAddress: rc.address }); say(`  closed: ${s2.signature.slice(0, 12)}`);
    expect((await ctx.lean.findAccount(t.kp.publicKey))!.positions).toEqual([]);
  }, 300_000);
});
