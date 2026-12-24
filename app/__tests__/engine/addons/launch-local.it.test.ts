// @vitest-environment node
/**
 * The one-press launch against the REAL programs on a local chain (surfpool), through the app's own flows. Needs a chain with the whole stack and a price keeper.
 *   LEAN_LOCAL_RPC=http://127.0.0.1:24200 LEAN_LOCAL_MANIFEST=<stack-manifest.public.json> LEAN_LOCAL_FUNDER=<funder key file> npx vitest run __tests__/engine/addons/launch-local.it.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { createAddonsContext } from "@/lib/engine/addons/loader";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DEFAULT_LAUNCH, LAUNCH_SOL_LAMPORTS, launchAndOpenFlow, listKnownFeeds, launchEnv, loadLaunches, maxOiFromNotional, memoryLaunchStore, readFeedState, listLauncherMarkets, type LaunchInputs, type OpenDeps, type OpenStage } from "@/lib/engine/addons/launcher";
import { openTradingFlow, planOpen, defaultDials, readEnableChain } from "@/lib/engine/addons/views/enable";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { rcTradeFlow, closeRcPositionFlow } from "@/lib/engine/addons/views/rc";
import { withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { sendPlan } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";

const RC = companions.riskController;
const RPC = process.env.LEAN_LOCAL_RPC, MANIFEST = process.env.LEAN_LOCAL_MANIFEST, FUNDER = process.env.LEAN_LOCAL_FUNDER;
const U = 1_000_000n;

describe.skipIf(!RPC || !MANIFEST || !FUNDER)("launch, trade and leave on real programs (local chain)", () => {
  let conn: Connection, ctx: AddonsContext, funder: Keypair;
  beforeAll(async () => {
    __setEngineForTest("lean");
    conn = new Connection(RPC!, "confirmed");
    const m = JSON.parse(readFileSync(MANIFEST!, "utf8"));
    funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
    const lean = await createEngineAdapter(conn, m);
    ctx = (await createAddonsContext(conn, lean, m))!.ctx;
  }, 60_000);

  /** a fresh wallet; `together` = it can sign several transactions in one approval */
  async function user(together: boolean, usdc = 5_000n * U, sol = 200_000_000) {
    const kp = Keypair.generate(), mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, kp.publicKey);
    await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: kp.publicKey, lamports: sol }),
      createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, kp.publicKey, mint), createMintToInstruction(mint, ata, funder.publicKey, usdc)), [funder], { commitment: "confirmed" });
    const approvals: number[] = [], sizes: number[] = [];
    const sign = (t: Transaction) => { t.partialSign(kp); return t; };
    const wallet = {
      publicKey: kp.publicKey,
      signTransaction: async (t: Transaction) => { approvals.push(1); return sign(t); },
      ...(together ? { signAllTransactions: async (ts: Transaction[]) => { approvals.push(ts.length); return ts.map(sign); } } : {}),
    };
    const stages: OpenStage[] = [];
    const d = { ctx, wallet } as unknown as OpenDeps;
    const bal = async () => BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount);
    return { kp, wallet, approvals, sizes, stages, d, bal, ata, lamports: () => conn.getBalance(kp.publicKey, "confirmed") };
  }
  async function inputs(symbol = "SOL"): Promise<LaunchInputs> {
    const feed = listKnownFeeds(ctx).find((f) => f.symbol === symbol)!;
    const feedPrice = (await readFeedState(ctx, feed.feed)).price!;
    return { ...DEFAULT_LAUNCH, feed, feedPrice, maxOi: maxOiFromNotional(10_000n * U, feedPrice)! };
  }

  it("a fresh wallet launches and opens in 2 approvals; the liquidity went in once; the market is listed open", async () => {
    const u = await user(true), store = memoryLaunchStore(), sol0 = await u.lamports(), t0 = Date.now();
    const r = await launchAndOpenFlow(u.d, await inputs(), { lpAmount: 1_000n * U }, { store, onStage: (s) => u.stages.push(s) });
    console.log(`launch + open: ${Date.now() - t0} ms, approvals ${JSON.stringify(u.approvals)}, ${sol0 - await u.lamports()} lamports, ${r.signatures.length} transactions`);
    expect(u.approvals).toEqual([1, 2]);
    expect(sol0 - await u.lamports()).toBeLessThan(LAUNCH_SOL_LAMPORTS); // what the page says it costs
    expect(u.stages).toEqual(["create", "price", "liquidity", "ready"]);
    expect(r.opened.state).toMatchObject({ stage: "ready", lpEquity: 1_000n * U });
    expect(await u.bal()).toBe(4_000n * U);
    expect(loadLaunches(store, ctx.dep.launcher!.cfg, u.kp.publicKey)).toEqual([]);
    invalidateReads();
    // anyone sees it, open
    const it0 = (await readMarketItems(ctx, null)).find((x) => x.address.toBase58() === r.market);
    expect(it0?.trading?.stage).toBe("ready");
    expect((await listLauncherMarkets(ctx)).some((x) => x.market.toBase58() === r.market && x.verified)).toBe(true);
    // a second press changes nothing: no approval, no money
    const n = u.approvals.length;
    expect((await openTradingFlow(u.d, { market: new PublicKey(r.market), record: new PublicKey(r.record), creator: u.kp.publicKey, lpAmount: 1_000n * U })).signatures).toEqual([]);
    expect(u.approvals.length).toBe(n);
    // and a tab that read the market before it was open cannot put the liquidity in twice: the network refuses the whole transaction
    const st = await readEnableChain(ctx, new PublicKey(r.market), u.kp.publicKey);
    const again = await planOpen(ctx, { creator: u.kp.publicKey, market: new PublicKey(r.market), dials: defaultDials(st.market, u.kp.publicKey), lpAmount: 1_000n * U, record: new PublicKey(r.record) });
    await expect(sendPlan({ connection: conn, wallet: u.d.wallet, plan: again })).rejects.toThrow();
    expect(await u.bal()).toBe(4_000n * U);
  }, 120_000);

  it("a busy network refuses the first read of every kind, before and between the approvals: still one press, 2 approvals, the liquidity once", async () => {
    const u = await user(true), store = memoryLaunchStore(), said: string[] = [], refused = new Set<string>();
    const reads = /^get(Balance|TokenAccountBalance|AccountInfo|MultipleAccountsInfo|LatestBlockhash|ProgramAccounts|MinimumBalanceForRentExemption)/;
    let phase = 0;
    const busy = new Proxy(conn, { get: (t, k) => {
      const v = Reflect.get(t, k);
      if (typeof v !== "function") return v;
      if (typeof k !== "string" || !reads.test(k)) return v.bind(t);
      return (...args: unknown[]) => {
        const key = `${phase}:${k}`;
        if (phase < 2 && !refused.has(key)) { refused.add(key); return Promise.reject(new Error('429 Too Many Requests: {"code":-32429,"message":"Too many requests: the RPC is rate limited."}')); }
        return v.apply(t, args);
      };
    } });
    const one = u.wallet.signTransaction, all = u.wallet.signAllTransactions!;
    const d = { ...u.d, ctx: { ...ctx, conn: busy as Connection }, onStatus: (m: string) => said.push(m), wallet: { ...u.wallet, signTransaction: async (t: Transaction) => { phase = 1; return one(t); }, signAllTransactions: async (t: Transaction[]) => { phase = 2; return all(t); } } } as unknown as OpenDeps;
    const r = await launchAndOpenFlow(d, await inputs(), { lpAmount: 1_000n * U }, { store });
    expect(refused.size).toBeGreaterThan(2);
    expect(said).toContain("The network is busy. Trying again…");
    expect(u.approvals).toEqual([1, 2]);
    expect(r.opened.state).toMatchObject({ stage: "ready", lpEquity: 1_000n * U });
    expect(await u.bal()).toBe(4_000n * U);
  }, 180_000);

  it("a wallet that signs one transaction at a time: 3 approvals", async () => {
    const u = await user(false);
    const r = await launchAndOpenFlow(u.d, await inputs("BTC"), { lpAmount: 500n * U });
    expect(u.approvals).toEqual([1, 1, 1]);
    expect(r.opened.state).toMatchObject({ stage: "ready", lpEquity: 500n * U });
  }, 120_000);

  it("stopped after the market exists (approval 2 declined): Finish launch continues with the same market", async () => {
    const u = await user(true), store = memoryLaunchStore(), i = await inputs();
    const real = u.wallet.signAllTransactions!;
    u.d.wallet.signAllTransactions = async () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); };
    const e = await launchAndOpenFlow(u.d, i, { lpAmount: 1_000n * U }, { store }).then(() => null, (x) => x as Error & { unopened?: unknown });
    expect(e).toBeTruthy(); expect(e!.unopened).toBeUndefined();
    expect(await u.bal()).toBe(5_000n * U);
    const [s] = loadLaunches(store, ctx.dep.launcher!.cfg, u.kp.publicKey);
    expect(s.done).toEqual([true, false]);
    u.d.wallet.signAllTransactions = real;
    const r = await launchAndOpenFlow(u.d, s.inputs, { lpAmount: 1_000n * U }, { store, resume: s });
    expect(r.market).toBe(s.market.publicKey.toBase58());
    expect(r.opened.state.stage).toBe("ready");
    expect(await u.bal()).toBe(4_000n * U);
  }, 120_000);

  it("stopped after the price is set: opening continues from the chain alone, in one approval", async () => {
    const u = await user(true);
    // the last transaction never leaves (closed tab): the wallet hands back a batch whose second transaction is dropped by the network
    const raw = conn.sendRawTransaction.bind(conn); let n = 0;
    conn.sendRawTransaction = (async (...a: Parameters<typeof raw>) => { if (++n >= 3) throw new Error("fetch failed"); return raw(...a); }) as typeof raw;
    const e = await launchAndOpenFlow({ ...u.d, sleep: async () => {} }, await inputs(), { lpAmount: 1_000n * U }).then(() => null, (x) => x as Error & { unopened?: { market: PublicKey; record: PublicKey } }).finally(() => { conn.sendRawTransaction = raw; });
    expect(e?.unopened).toBeTruthy();
    expect(await u.bal()).toBe(5_000n * U);
    const st = await readEnableChain(ctx, e!.unopened!.market, u.kp.publicKey);
    expect(st.stage).toBe("no-risk");
    const n0 = u.approvals.length;
    const r = await openTradingFlow(u.d, { market: e!.unopened!.market, record: e!.unopened!.record, creator: u.kp.publicKey, lpAmount: 1_000n * U });
    expect(u.approvals.length - n0).toBe(1);
    expect(r.state).toMatchObject({ stage: "ready", lpEquity: 1_000n * U });
    expect(await u.bal()).toBe(4_000n * U);
  }, 180_000);

  it("a stranger at the controller's address, then two tabs at once: the market opens and the liquidity goes in once", async () => {
    const u = await user(true), stranger = await user(false);
    const raw = conn.sendRawTransaction.bind(conn); let n = 0;
    conn.sendRawTransaction = (async (...a: Parameters<typeof raw>) => { if (++n >= 3) throw new Error("fetch failed"); return raw(...a); }) as typeof raw;
    const e = await launchAndOpenFlow({ ...u.d, sleep: async () => {} }, await inputs(), { lpAmount: 1_000n * U }).then(() => null, (x) => x as Error & { unopened?: { market: PublicKey; record: PublicKey } }).finally(() => { conn.sendRawTransaction = raw; });
    const { market, record } = e!.unopened!, prog = ctx.dep.risk!.program, creator = u.kp.publicKey, [cfg] = RC.deriveRiskCfg(prog, market, creator);
    // money sent to the address, and the account already allocated and assigned by somebody else
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: stranger.kp.publicKey, toPubkey: cfg, lamports: 5_000_000 }), RC.prepareCfg(prog, { market, creator }), RC.prepareCfg(prog, { market, creator })), [stranger.kp], { commitment: "confirmed" });
    expect((await conn.getAccountInfo(cfg))!.owner.equals(prog)).toBe(true);
    expect((await readEnableChain(ctx, market, creator)).stage).toBe("no-risk");
    // both tabs read "not open" before either sends
    const go = () => openTradingFlow({ ...u.d }, { market, record, creator, lpAmount: 1_000n * U });
    const both = await Promise.allSettled([go(), go()]);
    expect(both.some((x) => x.status === "fulfilled")).toBe(true);
    expect(await readEnableChain(ctx, market, creator)).toMatchObject({ stage: "ready", lpEquity: 1_000n * U });
    expect(await u.bal()).toBe(4_000n * U);
  }, 240_000);

  it("too little USDC or SOL is said before the first approval", async () => {
    const poor = await user(true, 100n * U);
    await expect(launchAndOpenFlow(poor.d, await inputs(), { lpAmount: 1_000n * U })).rejects.toThrow(/holds 100/);
    const dry = await user(true, 5_000n * U, 5_000_000);
    await expect(launchAndOpenFlow(dry.d, await inputs(), { lpAmount: 1_000n * U })).rejects.toThrow(/SOL/);
    expect([...poor.approvals, ...dry.approvals]).toEqual([]);
  }, 60_000);

  it("another wallet trades on the new market and closes; then the creator takes the liquidity out", async () => {
    const c = await user(true), t = await user(true, 2_000n * U);
    const r = await launchAndOpenFlow(c.d, await inputs(), { lpAmount: 1_000n * U });
    invalidateReads();
    const item = (await readMarketItems(ctx, t.kp.publicKey)).find((x) => x.address.toBase58() === r.market)!;
    expect(item.riskCfg).toBeTruthy();
    const { created } = await ctx.lean.planCreateAccount({ owner: t.kp.publicKey }).then(async (p) => { await sendPlan({ connection: conn, wallet: t.d.wallet, plan: p }); return p; });
    await sendPlan({ connection: conn, wallet: t.d.wallet, plan: await ctx.lean.planDeposit({ owner: t.kp.publicKey, account: created!, sourceToken: t.ata, amount: 500n * U }) });
    const qty = (100n * U * U) / item.markPrice; // about 100 USDC
    const t0 = Date.now();
    await rcTradeFlow(t.d, { cfgAddress: item.riskCfg!, buys: true, qty });
    console.log(`trade: ${Date.now() - t0} ms`);
    invalidateReads();
    const held = (await readMarketItems(ctx, t.kp.publicKey)).find((x) => x.address.toBase58() === r.market)!;
    expect(held.position?.side).toBe("long");
    // while the position is open the creator's liquidity is held back
    const no = await withdrawPress(c.d, { cfgAddress: item.riskCfg!, amount: 1n * U });
    expect(no).toMatchObject({ kind: "refused", code: 1036 });
    await closeRcPositionFlow(t.d, { cfgAddress: item.riskCfg! });
    invalidateReads();
    expect((await readMarketItems(ctx, t.kp.publicKey)).find((x) => x.address.toBase58() === r.market)!.position).toBeNull();
    // the trader leaves with what is left
    const acct = (await ctx.lean.findAccount(t.kp.publicKey))!;
    await sendPlan({ connection: conn, wallet: t.d.wallet, plan: await ctx.lean.planWithdraw({ owner: t.kp.publicKey, account: acct.address, destToken: t.ata }) });
    const left = await t.bal();
    console.log(`trader: 2000 USDC -> ${left}`);
    expect(left > 1_990n * U && left <= 2_000n * U).toBe(true);
    // and the creator takes everything out
    const lp = (await readEnableChain(ctx, new PublicKey(r.market), c.kp.publicKey)).lpEquity, b0 = await c.bal();
    const out = await withdrawPress(c.d, { cfgAddress: item.riskCfg!, amount: lp });
    expect(out).toMatchObject({ kind: "sent", amount: lp });
    expect(await c.bal()).toBe(b0 + lp);
  }, 180_000);
});
