// @vitest-environment node
/** Where the creator's share of the fees goes, on the REAL programs: the app's own launch under each launcher config, trades, what My markets reads, and the press that adds fees to the liquidity. Runs like way-out-walk.it.test.ts */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parsePortfolio } from "@percolator/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { launchTokenFlow, pendingLaunches } from "@/lib/engine/addons/token-launch";
import { DEFAULT_BUFFER } from "@/lib/engine/addons/token-launch/terms";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { NO_CHOICE, launchCfg, planClaim, readEarnings, readSplits, type FeesTo } from "@/lib/engine/addons/launcher/earnings";
import { PAID_MEANWHILE, addFeesFlow } from "@/lib/engine/addons/launcher/reinvest";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { REFILL_HOLD_MS, REFILL_PENDING, readEnableChain } from "@/lib/engine/addons/views/enable";
import { readLimitsInput } from "@/lib/engine/addons/views/rc";
import { SDK, U, realWorld, sitDown, type RealWorld } from "./real-world";
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
/** the feed list that the app's server answers with */ const h_ = vi.hoisted(() => ({ list: null as object | null }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), feedsFor: async () => h_.list }));
const { launcher: L, riskController: RC } = companions, BPS = 10_000n;

/** a second config like the world's own; `change` makes it another one */
async function secondCfg(w: Any, change: object = {}): Promise<PublicKey> {
  const X = (await import(/* @vite-ignore */ `${SDK}/src/companions/launcher.ts`)) as Any, base = X.parseLauncherCfg(w.data(w.lcfg.publicKey)), cfg = Keypair.generate(), registry = Keypair.generate(), p = w.addons.launcher;
  w.send([w.fresh(cfg, p, X.LAUNCHER_CFG_SIZE), w.fresh(registry, p, X.FEED_REGISTRY_SIZE), X.initLauncher(p, { ...base, bufferBps: 8_000n, ...change, cfg: cfg.publicKey, registry: registry.publicKey, authority: w.admin.publicKey, gateCfg: base.betaGate })], [cfg, registry, w.admin]).must();
  return cfg.publicKey;
}
async function stage() {
  const s = await realWorld(), { w, x } = s, B = await secondCfg(w), creator = Keypair.generate(), me = creator.publicKey, mint = s.ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, me); w.fund(me);
  w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, mint), createTransferInstruction(w.tokenAccount(me, 5_000n * U), ata, me, 5_000n * U)], [creator]).must();
  const conn = Object.assign(s.conn, {
    getBalance: async () => 5_000_000_000, getTokenAccountBalance: async (k: PublicKey) => { try { return { value: { amount: `${w.tokens(k)}` } }; } catch { throw new Error("could not find account"); } }, getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const with_ = (launcher: object) => ({ ...s.ctx, conn, dep: { ...s.ctx.dep, launcher: { ...s.ctx.dep.launcher!, ...launcher }, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } }) as unknown as AddonsContext;
  const ctx = with_({ cfgBuffer: B }), before: (() => void)[] = [], sizes: number[] = [];
  /** one signature of the creator, who also pays: what a wallet sends */
  const after: (() => void)[] = [], sender = async ({ plan, wallet }: Any) => {
    before.shift()?.();
    const t = new Transaction({ feePayer: me, recentBlockhash: w.svm.latestBlockhash() }).add(...plan.instructions); t.sign(creator, ...plan.signers); const raw = t.serialize(); sizes.push(raw.length);
    await wallet?.signTransaction?.(t); // (the app's own wallet guards count this)
    const r = w.sendSigned(t); if (!r.ok) throw new Error(`Transaction failed: {"InstructionError":[0,{"Custom":${r.code}}]}`); after.shift()?.(); return `sig${sizes.length}`;
  };
  h_.list = { program: w.addons.pushFeed.toBase58(), set: w.set.publicKey.toBase58(), feeds: [{ feed: x.source.toBase58(), mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", displaySymbol: "TOK", unitExp: 0, tier: "thin", flags: [] }] };
  const store = memoryLaunchStore(), deps = (c = ctx) => ({ ctx: c, wallet: { publicKey: me, signTransaction: async (t: Transaction) => t } as Any, store, sender: sender as never, sleep: async () => {} });
  const launch = (feesTo?: FeesTo, c = ctx, resume?: PublicKey) => launchTokenFlow({ ...deps(c), feed: async () => ({ status: "active", feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }) as Any },
    { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * U, bufAmount: DEFAULT_BUFFER, ...(feesTo ? { feesTo } : {}) }, ...(resume ? { resume } : {}) });
  /** trades on a launched market until fees wait */
  const trade = async (r: { market: string; record: string }) => {
    const { PublicKey: K } = await import("@solana/web3.js"), market = new K(r.market), record = new K(r.record), cfg = RC.deriveRiskCfg(w.addons.riskController, market, me)[0], st = await readEnableChain(ctx, market, me), rec = L.parseMarketRecord(w.data(record));
    const y: Any = { ...x, market, record, creator, id: w.market(market).marketId, relayCfg: rec.adapterCfg, relayPda: companions.feedRelay.deriveRelayPda(w.addons.feedRelay, rec.adapterCfg)[0], keys: { ...x.keys, cfg, market, lpPortfolio: st.cfg!.lpPortfolio, rcPda: RC.deriveRcPda(w.addons.riskController, cfg)[0] } };
    for (let i = 0; i < 3; i++) w.tick(y, s.desk.price);
    const { OrderDesk } = (await import(/* @vite-ignore */ `${SDK}/test/e2e/order-desk.ts`)) as Any, desk = new OrderDesk(w, y); desk.price = s.desk.price;
    await sitDown({ ...s, x: y, desk, wallet: s.wallet } as RealWorld, 1_000n * U, 1n * U);
    return { market, record, y };
  };
  const rec = async (r: { record: string }) => L.parseMarketRecord(w.data({ toBase58: () => r.record } as Any));
  /** the market as the lists of the app have it */
  const listed = async (r: { market: string }, c = ctx) => (await readMarketItems(c, me)).find((i) => i.address.toBase58() === r.market);
  return { ...s, B, creator, me, ata, ctx, with_, before, after, sizes, deps, store, launch, trade, rec, listed, usdc: () => w.tokens(ata) as bigint };
}
/** what a payout sends to the creator, by somebody who is not the creator: the keeper */
const keeperPays = async (h: Awaited<ReturnType<typeof stage>>, record: PublicKey) => { const plan = await planClaim(h.ctx, { record, payer: h.w.payer.publicKey }); return () => { h.w.send(plan.instructions, []).must(); }; };

describe.skipIf(!SDK)("the creator's share of the fees, on the real programs", () => {
  beforeEach(() => { globalThis.localStorage?.clear?.(); });

  it("'loss buffer': launched under the second config; the fees go there to the atom, nothing to the creator, and the pages say so", async () => {
    const h = await stage(), r = await h.launch("buffer"), rec = await h.rec(r); expect(r.state.stage).toBe("ready");
    expect([rec.cfg.toBase58(), rec.protocolBps, rec.bufferBps]).toEqual([h.B.toBase58(), 2_000n, 8_000n]);
    const { market, record } = await h.trade(r), at = r.market, fees = h.w.market(market).rewardAccrued as bigint; expect(fees).toBeGreaterThan(0n);
    const e = (await readEarnings(h.ctx, [record])).get(at)!; expect([e.shareBps, e.bufferBps, e.claimable, e.claimed, e.buffered, e.bufferWaits]).toEqual([0n, 8_000n, 0n, 0n, 0n, (fees * 8_000n) / BPS]);
    const had = h.usdc(), buffer = h.w.market(market).buffer as bigint; (await keeperPays(h, record))();
    expect(h.w.market(market).buffer - buffer).toBe((fees * 8_000n) / BPS); expect(h.usdc() - had).toBe(fees - (fees * 2_000n) / BPS - (fees * 8_000n) / BPS); expect(h.usdc() - had).toBeLessThanOrEqual(1n);
    const after = (await readEarnings(h.ctx, [record])).get(at)!; expect([after.claimable, after.buffered, after.bufferWaits]).toEqual([0n, (fees * 8_000n) / BPS, 0n]);
    // the pages know it as ours, and only while the deployment names the second config
    const it_ = await h.listed(r); expect([it_?.creator?.toBase58(), it_?.record?.toBase58(), it_?.trading?.stage]).toEqual([h.me.toBase58(), r.record, "ready"]); expect((await h.listed(r, h.with_({})))?.record ?? null).toBeNull();
    const [risk] = RC.deriveRiskCfg(h.w.addons.riskController, market, h.me); expect((await readLimitsInput(h.ctx, risk)).marketAddress.toBase58()).toBe(at);
  }, 120_000);

  it("no choice, 'my wallet' and 'liquidity' are the first config: 68 % is the creator's", async () => {
    for (const to of [undefined, "wallet", "liquidity"] as const) { const h = await stage(), rec = await h.rec(await h.launch(to)); expect([rec.cfg.toBase58(), rec.bufferBps]).toEqual([h.w.lcfg.publicKey.toBase58(), 1_200n]); }
  }, 120_000);

  it("a launch that stopped after its first step goes on under the config it began with, whatever is chosen then", async () => {
    const h = await stage(); h.before.push(() => {}, () => { throw new Error("User rejected the request."); });
    await expect(h.launch("buffer")).rejects.toThrow(); const [note] = pendingLaunches(h.store, h.w.lcfg.publicKey, h.me); expect(note?.chose?.feesTo).toBe("buffer");
    const { PublicKey: K } = await import("@solana/web3.js"), r = await h.launch("wallet", h.ctx, new K(note!.record)); expect(r.state.stage).toBe("ready"); expect((await h.rec(r)).bufferBps).toBe(8_000n); expect(pendingLaunches(h.store, h.w.lcfg.publicKey, h.me)).toEqual([]);
  }, 120_000);

  it("a second config that differs in more than the split, leaves the creator a part, or is somebody else's account: no choice, and no launch under it", async () => {
    const h = await stage(), w = h.w, stranger = Keypair.generate().publicKey; expect((await readSplits(h.ctx)).buffer?.bufferBps).toBe(8_000n); expect((await readSplits(h.with_({}))).buffer).toBeNull();
    for (const change of [{ bufDelay: 9_000n }, { protocolOwner: stranger }, { bufferBps: 7_999n }, { protocolBps: 1_000n, bufferBps: 9_000n }]) {
      const c = h.with_({ cfgBuffer: await secondCfg(w, change) }); expect((await readSplits(c)).buffer).toBeNull(); await expect(launchCfg(c, "buffer")).rejects.toThrow(NO_CHOICE); await expect(h.launch("buffer", c)).rejects.toThrow(NO_CHOICE);
    }
    await expect(launchCfg(h.with_({ cfgBuffer: h.x.market }), "buffer")).rejects.toThrow(/not owned by the launcher/); await expect(launchCfg(h.with_({}), "buffer")).rejects.toThrow(NO_CHOICE);
    expect(h.usdc()).toBe(5_000n * U); expect(h.sizes).toEqual([]);
  }, 120_000);

  it("'add to liquidity': one signature claims and deposits; to the atom, and nothing waits after it", async () => {
    const h = await stage(), { market, record, y } = await h.trade(await h.launch("liquidity")), id = market.toBase58(), lp = () => parsePortfolio(h.w.data(y.keys.lpPortfolio)).capital, n = h.sizes.length;
    const e = (await readEarnings(h.ctx, [record])).get(id)!, amount = e.claimable, had = h.usdc(), in_ = lp(); expect(amount).toBeGreaterThan(10_000n);
    await addFeesFlow(h.deps(), { market, record, amount });
    expect(h.sizes.length - n).toBe(1); expect(h.sizes.at(-1)!).toBeLessThanOrEqual(1_232 - 60); expect(lp() - in_).toBe(amount); expect(h.usdc()).toBe(had);
    const now = (await readEarnings(h.ctx, [record])).get(id)!; expect([now.claimable, now.claimed]).toEqual([0n, amount]);
  }, 120_000);

  it("the keeper pays a moment before: nothing is added, the words say so, and typed it goes in from the wallet", async () => {
    const h = await stage(), { market, record, y } = await h.trade(await h.launch("liquidity")), id = market.toBase58(), lp = () => parsePortfolio(h.w.data(y.keys.lpPortfolio)).capital, had = h.usdc(), in_ = lp();
    const e = (await readEarnings(h.ctx, [record])).get(id)!; h.before.push(await keeperPays(h, record));
    await expect(addFeesFlow(h.deps(), { market, record, amount: e.claimable })).rejects.toThrow(PAID_MEANWHILE); expect([lp() - in_, h.usdc() - had]).toEqual([0n, e.claimable]);
    const amount = e.claimable; expect((await readEarnings(h.ctx, [record])).get(id)!.claimable).toBe(0n);
    await addFeesFlow(h.deps(), { market, record, amount }); expect([lp() - in_, h.usdc() - had]).toEqual([amount, 0n]);
  }, 120_000);

  it("a deposit that is in, but whose answer never came: no other one goes out, and the chain no longer shows them as waiting", async () => {
    const h = await stage(), { market, record, y } = await h.trade(await h.launch("liquidity")), id = market.toBase58(), lp = () => parsePortfolio(h.w.data(y.keys.lpPortfolio)).capital, in_ = lp(), n = h.sizes.length;
    const amount = (await readEarnings(h.ctx, [record])).get(id)!.claimable; h.after.push(() => { throw new Error("Confirmation timeout (90s) — tx may still land. Check explorer: abc"); });
    await expect(addFeesFlow(h.deps(), { market, record, amount })).rejects.toThrow(/may still land/); expect(lp() - in_).toBe(amount);
    await expect(addFeesFlow(h.deps(), { market, record, amount })).rejects.toThrow(REFILL_PENDING); expect([h.sizes.length - n, lp() - in_]).toEqual([1, amount]);
    expect((await readEarnings(h.ctx, [record])).get(id)!.claimable).toBe(0n);
  }, 120_000);

  it("pack C 1: a deposit that never landed leaves the fees waiting, and they go in once it can no longer land", async () => {
    const h = await stage(), { market, record, y } = await h.trade(await h.launch("liquidity")), id = market.toBase58(), lp = () => parsePortfolio(h.w.data(y.keys.lpPortfolio)).capital, in_ = lp(), amount = (await readEarnings(h.ctx, [record])).get(id)!.claimable;
    const lost = { ...h.deps(), sender: (async ({ wallet, plan }: Any) => { await wallet.signTransaction(new Transaction({ feePayer: h.me, recentBlockhash: h.w.svm.latestBlockhash() }).add(...plan.instructions)); throw new Error("Confirmation timeout (90s) — tx may still land. Check explorer: abc"); }) as never };
    await expect(addFeesFlow(lost, { market, record, amount })).rejects.toThrow(/may still land/); await expect(addFeesFlow(h.deps(), { market, record, amount })).rejects.toThrow(REFILL_PENDING);
    vi.useFakeTimers({ now: Date.now() + REFILL_HOLD_MS + 1, toFake: ["Date"] });
    try {
      expect([(await readEarnings(h.ctx, [record])).get(id)!.claimable, lp() - in_]).toEqual([amount, 0n]);
      await addFeesFlow(h.deps(), { market, record, amount }); expect(lp() - in_).toBe(amount);
    } finally { vi.useRealTimers(); }
  }, 120_000);

  it("more than the wallet has with the fees, less than a cent, or another wallet's market: refused before the wallet opens", async () => {
    const h = await stage(), { market, record } = await h.trade(await h.launch()), n = h.sizes.length, e = (await readEarnings(h.ctx, [record])).get(market.toBase58())!;
    await expect(addFeesFlow(h.deps(), { market, record, amount: h.usdc() + e.claimable + 1n })).rejects.toThrow(/Your wallet has/); await expect(addFeesFlow(h.deps(), { market, record, amount: 9_999n })).rejects.toThrow(/at least \$0.01/);
    const other = Keypair.generate().publicKey; h.w.fund(other); await expect(addFeesFlow({ ...h.deps(), wallet: { publicKey: other, signTransaction: async (t: Transaction) => t } as Any }, { market, record, amount: U })).rejects.toThrow(/could not be read/); expect(h.sizes.length).toBe(n);
  }, 120_000);
});
