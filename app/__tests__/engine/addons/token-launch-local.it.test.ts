// @vitest-environment node
/**
 * "I have a token" to "it trades", through the app's own registrar and flows, against the REAL programs on a local chain with real price pushers that read mainnet pools (read only).
 * Needs the stack, three pushers and the keeper to be running:
 *   LEAN_LOCAL_RPC=http://127.0.0.1:24700 LEAN_LOCAL_MANIFEST=<stack-manifest.public.json> LEAN_LOCAL_FUNDER=<key file> LEAN_LOCAL_FEED_ADMIN=<key file> [TOKENS=<mint,mint>] npx vitest run __tests__/engine/addons/token-launch-local.it.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { appendFileSync, readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type Signer } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { createAddonsContext } from "@/lib/engine/addons/loader";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher";
import { DEFAULT_BUFFER, launchTokenFlow, readTokenLaunch, U, unfinishedHere, type TokenLaunchDeps, type TokenStage } from "@/lib/engine/addons/token-launch";
import { BusyError, type FeedReply } from "@/lib/feeds/client";
import { diskFetch } from "./jup-disk";
import { registerFeed } from "@/lib/feeds/registrar";
import { depositFlow } from "@/lib/engine/flows";
import { closeRcPositionFlow, rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { runPlan } from "@/lib/engine/addons/context";
import type { EnginePlan } from "@/lib/engine/types";
import { bySeat, readPool, readSeatView } from "@/lib/engine/addons/seat/read";
import { planAskClose, planDropClose, planEnter, planLeave, planRemoveKey, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { closeAll, seatOrder, type Wish } from "@/lib/engine/addons/seat/flow";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { Lane } from "@/lib/engine/addons/seat/servers";
import type { TradeKey } from "@/lib/engine/addons/seat/keys";
import nacl from "tweetnacl";
import WebSocket from "ws";
import { parseMarket, readRiskCfg } from "@percolator/lean";
import { invalidateReads } from "@/lib/engine/poll";

const RPC = process.env.LEAN_LOCAL_RPC, MANIFEST = process.env.LEAN_LOCAL_MANIFEST, FUNDER = process.env.LEAN_LOCAL_FUNDER, ADMIN = process.env.LEAN_LOCAL_FEED_ADMIN;
const NEET = "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump";
const TOKENS = (process.env.TOKENS ?? NEET).split(",");
const ORDERS = (process.env.LEAN_LOCAL_ORDERS ?? "ws://127.0.0.1:24751,ws://127.0.0.1:24752,ws://127.0.0.1:24753").split(",");
const keyFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8")) as number[]));
const disk = process.env.LT_DISK ? diskFetch(process.env.LT_DISK) : fetch;
const say = (s: string) => { const line = `${new Date().toISOString().slice(11, 19)} ${s}`; if (process.env.LT_LOG) appendFileSync(process.env.LT_LOG, line + "\n"); else console.log(line); };
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!RPC || !MANIFEST || !FUNDER || !ADMIN)("a market on any token, on real programs (local chain)", () => {
  let conn: Connection, ctx: AddonsContext, funder: Keypair, admin: Keypair;
  beforeAll(async () => {
    __setEngineForTest("lean");
    conn = new Connection(RPC!, "confirmed");
    const m = JSON.parse(readFileSync(MANIFEST!, "utf8"));
    funder = keyFile(FUNDER!); admin = keyFile(ADMIN!);
    ctx = (await createAddonsContext(conn, await createEngineAdapter(conn, m), m))!.ctx;
  }, 60_000);

  /** the server's side: the same registrar the route calls */
  const feed = async (mint: string, quote: boolean): Promise<FeedReply> => {
    const send = async (c: Connection, tx: Transaction, signers: Signer[]) => sendAndConfirmTransaction(c, tx, signers, { commitment: "confirmed" });
    const r = await registerFeed({ conn, admin, ids: { program: ctx.dep.pushFeed!.program, set: ctx.dep.pushFeed!.set }, send, ...(process.env.LT_DISK ? { fetch: disk } : {}) }, mint, `ip${Math.random()}`, quote);
    if (r.status === "unavailable") throw new BusyError(r.error);
    if (r.status === "limited") throw new Error(r.error);
    return r;
  };
  async function user(usdc = 5_000n * U, sol = 200_000_000) {
    const kp = Keypair.generate(), mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, kp.publicKey);
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: kp.publicKey, lamports: sol }),
      createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, kp.publicKey, mint), createMintToInstruction(mint, ata, funder.publicKey, usdc)), [funder], { commitment: "confirmed" });
    const approvals: number[] = [], stages: TokenStage[] = [], store = memoryLaunchStore(), sign = (t: Transaction) => { t.partialSign(kp); return t; };
    const wallet = { publicKey: kp.publicKey, signTransaction: async (t: Transaction) => { approvals.push(1); return sign(t); }, signAllTransactions: async (ts: Transaction[]) => { approvals.push(ts.length); return ts.map(sign); } };
    const d = { ctx, wallet, store, feed, onStage: (s: TokenStage) => { stages.push(s); say(`  ${s}`); } } as unknown as TokenLaunchDeps;
    return { kp, wallet, approvals, stages, store, d, bal: async () => BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount), lamports: () => conn.getBalance(kp.publicKey, "confirmed") };
  }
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
    const shut = lane.open({ pool: cfg, seat: deriveSeat(pool.program, cfg, t.kp.publicKey)[0], portfolio: null });
    try {
      for (let i = 0; lane.state(cfg).prices.length < 2 && i < 60; i++) await later(500);
      say(`  servers: ${JSON.stringify(lane.state(cfg), (_, v) => (typeof v === "bigint" ? `${v}` : v))}`);
      await sendIt("first trade's approval", () => planEnter({ ...base, key: key.publicKey, amount: 500n * U }));
      expect(t.approvals).toEqual([1]); expect(await t.bal()).toBe(500n * U);
      const trade = async (w: Wish) => { for (let i = 0; ; i++) { const v = await view(), t0 = performance.now(); let ms = 0; const e = await seatOrder(td, { address: v.address, seat: v.seat }, w, (x) => { if (x.at === "filled") ms = performance.now() - t0; });
        if (e.kind === "filled") { say(`  ${w.buys ? "buy" : "sell"}${w.reduceOnly ? " (reduce)" : ""}: filled ${e.fill.qty} at ${e.fill.px} in ${Math.round(ms)} ms`); return e.fill; } say(`  ${e.kind}: ${e.text}`); if (i >= 6) throw new Error(e.text); await later(3_000); } };
      const up = (price * 110n) / 100n, down = (price * 90n) / 100n;
      const f = await trade({ buys: true, qty, worst: up }); expect(f).toMatchObject({ qty, exit: false }); expect(await held()).toBe(qty);
      await trade({ buys: false, qty: qty / 4n, worst: down, reduceOnly: true }); expect(await held()).toBe(qty - qty / 4n);
      const out = await trade(closeAll(true, down)); expect(out.exit).toBe(true); expect(await held()).toBe(0n);
      await trade({ buys: false, qty, worst: down }); expect((await view()).account.positions[0].side).toBe("short");
      expect(t.approvals).toEqual([1]); // no wallet window since the first
      // the servers are not asked for this one
      await sendIt("ask for a close", () => planAskClose(base)); expect((await view()).seat.asked).toBe(true);
      const v = await view(); await expect(seatOrder(td, { address: v.address, seat: v.seat }, closeAll(false, up))).resolves.toMatchObject({ kind: "refused", why: "asked" });
      for (let i = 0; i < 8 && (await view()).seat.asked; i++) { await later(3_000); await runPlan(t.d, "finish the close", () => planSettleClose(base)).then((r) => cost("finish the close", r.signature)).catch((e) => say(`  not yet: ${(e as Error).message.slice(0, 120)}`)); }
      const settled = !(await view()).seat.asked; // looked at last, so that a close that never fills still shows whether the rest works
      if (!settled) { await sendIt("cancel the close", () => planDropClose(base)); await trade(closeAll(false, up)); }
      expect(await held()).toBe(0n);
      await sendIt("remove this device", () => planRemoveKey({ ...base, key: key.publicKey })); const w = await view(); await expect(seatOrder(td, { address: w.address, seat: w.seat }, { buys: true, qty, worst: up })).resolves.toMatchObject({ kind: "refused", why: "key" });
      await sendIt("withdraw all", () => planLeave(base)); expect(await readSeatView(ctx, pool, t.kp.publicKey)).toBeNull();
      const end = await t.bal(); say(`  out with ${end} of ${1_000n * U}; ${sol0 - await t.lamports()} lamports of fees in all`); expect(end > 985n * U && end <= 1_005n * U).toBe(true);
      expect(settled, "a close asked on the chain fills without the price servers").toBe(true);
    } finally { shut(); }
  }

  it.concurrent.each(TOKENS)("%s: launch in at most 2 approvals, trade, close, and nothing twice", async (mint) => {
    const u = await user(), sol0 = await u.lamports(), t0 = Date.now();
    const r = await launchTokenFlow(u.d, { mint, symbol: "T", choices });
    say(`launched ${r.market} in ${Date.now() - t0} ms, approvals ${JSON.stringify(u.approvals)}, ${sol0 - await u.lamports()} lamports`);
    for (const [i, s] of r.signatures.slice(-3).entries()) await cost(["market", "price", "open"][i]!, s);
    expect(u.approvals.at(-1)).toBe(3); expect(u.approvals.length).toBeLessThanOrEqual(2); // the feed's rent when it has none yet, then everything else
    const n = u.approvals.length;
    expect(u.stages).toEqual(["check", "feed", "market", "price", "open", "ready"]);
    expect(await u.bal()).toBe(3_800n * U);
    expect((await readTokenLaunch(ctx, u.kp.publicKey, new PublicKey(r.record))).stage).toBe("priced");
    expect(await unfinishedHere({ ctx, store: u.store, creator: u.kp.publicKey })).toEqual([]);
    // a second press on it changes nothing: no approval, no money
    expect((await launchTokenFlow(u.d, { mint, symbol: "T", choices, resume: new PublicKey(r.record) })).signatures).toEqual([]);
    expect(u.approvals).toHaveLength(n);

    invalidateReads();
    const market = new PublicKey(r.market), D = ctx.lean.deployment, rc = (await readRiskCfg(conn, { riskProgram: ctx.dep.risk!.program, percolator: D.programs.percolator, dex: D.dex, market, creator: u.kp.publicKey }))!;
    const price = parseMarket((await conn.getAccountInfo(market, "confirmed"))!.data).markPrice, qty = (100n * U * U) / price;
    if (bySeat(rc.cfg)) return seatJourney(rc.address, price, qty);
    const t = await user(), fd = { adapter: ctx.lean, connection: conn, wallet: t.wallet } as unknown as Parameters<typeof depositFlow>[0];
    await depositFlow(fd, 500n * U);
    const s1 = await order(t.d, rc.address, true, qty); say(`  bought for $100: ${s1.signature.slice(0, 12)}`);
    const s2 = await closeRcPositionFlow(t.d, { cfgAddress: rc.address }); say(`  closed: ${s2.signature.slice(0, 12)}`);
    expect((await ctx.lean.findAccount(t.kp.publicKey))!.positions).toEqual([]);
  }, 300_000);
});
