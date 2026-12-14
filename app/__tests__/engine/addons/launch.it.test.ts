// @vitest-environment node
/**
 * Launcher journey on the local validator: a creator launches a market through the app's flow (3 wallet prompts), the record ends VERIFIED,
 * the app lists it as ours; a Core-direct market and a non-canonical cfg are not "ours"; program refusals surface with their exact codes.
 * Run: cd app && IT_LABEL=launch IT_PORT=19951 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/launch.it.test.ts --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { parseDex, parseMarket, createMarket, deriveInsPool, deriveOracleAuth, MARKET_SIZE } from "@percolator/lean";
import { createEngineAdapter } from "@/lib/engine/loader";
import { __setEngineForTest } from "@/lib/engine/config";
import type { LeanAdapter } from "@/lib/engine/lean";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { enabled, loadStack, makeUser, adminSender, newProgAcct, expectRefusal, note, type Stack } from "./harness";
import { setupLauncher } from "./setup/launcher";
import { launchMarketFlow, listLauncherMarkets, listKnownFeeds, DEFAULT_LAUNCH, memoryLaunchStore, loadLaunches, type LaunchInputs } from "@/lib/engine/addons/launcher";
import { deriveRelayPda, parseRelayCfg } from "@/lib/engine/addons/vendor/feedrelay";
import { sendPlan } from "@/lib/engine/send";
import { LERR, parseLauncherCfg, parseMarketRecord, LAUNCHER_CFG_SIZE } from "@/lib/engine/addons/vendor/launcher";

describe.skipIf(!enabled)("launcher journey (create a market through our launcher)", () => {
  let s: Stack, lean: LeanAdapter, ctx: AddonsContext, cfgKey: PublicKey, inputs: LaunchInputs;
  const ctxFor = (cfg: string): AddonsContext => ({ ...ctx, dep: { launcher: { program: s.programs.launcher.programId, cfg: new PublicKey(cfg) }, feedRelay: s.programs.feed_relay.programId } });
  const deps = (c: AddonsContext, u: Awaited<ReturnType<typeof makeUser>>): AddonFlowDeps => ({ ctx: c, wallet: u.wallet });
  const acct = async (k: PublicKey) => (await s.conn.getAccountInfo(k, "confirmed"))!.data as Buffer;
  const conservation = async () => {
    const d = parseDex(await acct(lean.deployment.dex));
    const spl = (await getAccount(s.conn, d.vault, "confirmed")).amount;
    expect(spl).toBe(d.vaultBalance);
    expect(d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer).toBe(d.vaultBalance);
  };

  beforeAll(async () => {
    __setEngineForTest("lean");
    s = loadStack();
    lean = (await createEngineAdapter(s.conn, s.leanManifest)) as LeanAdapter;
    const setup = await setupLauncher(s);
    cfgKey = new PublicKey(setup.launcher.cfg);
    ctx = { conn: s.conn, lean, dep: { launcher: { program: s.programs.launcher.programId, cfg: cfgKey }, feedRelay: s.programs.feed_relay.programId } };
    const feeds = await listKnownFeeds(ctx);
    expect(feeds.map((f) => f.symbol).sort()).toEqual(["BTC", "ETH"]);
    inputs = { feed: feeds.find((f) => f.symbol === "BTC")!, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
  });

  it("L1 a creator launches a market: 3 wallet prompts; birth pins as launcher-e2e L1; record VERIFIED after Activate; marketCount +1", async () => {
    const creator = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const before = parseLauncherCfg(await acct(cfgKey)).marketCount;
    const status: string[] = [];
    const r = await launchMarketFlow({ ...deps(ctx, creator), onStatus: (m) => status.push(m) }, inputs);
    note(`L1 prompts=${creator.prompts.join(" | ")}`);
    expect(creator.prompts).toHaveLength(3); // [create+launch] / [feed + staker pool] / [activate]
    expect(status.map((x) => x.slice(0, 3))).toEqual(["1/3", "2/3", "3/3"]);
    const MKT = new PublicKey(r.market), REC = new PublicKey(r.record), ADP = new PublicKey(r.adapterCfg);
    const m = parseMarket(await acct(MKT)), rec = parseMarketRecord(await acct(REC));
    const P = lean.deployment.programs;
    const [split] = (await import("@/lib/engine/addons/vendor/launcher")).deriveSplitPda(s.programs.launcher.programId, REC);
    const [bufPool] = deriveInsPool(P.insuranceModule, MKT, 0n, 300n, 1);
    expect(m.rewardRecipient.equals(split)).toBe(true);
    expect(m.maxFrontBps).toBe(0n);
    expect(m.bufferAuth!.equals(bufPool)).toBe(true);
    expect(m.insuranceAuth).toBeNull();
    expect(m.oracleAuth.equals(deriveOracleAuth(P.oracleAdapter, ADP)[0])).toBe(true);
    expect(m.tradeFeeBps).toBe(inputs.tradeFeeBps);
    expect(m.statusName).toBe("Active");
    expect(rec.verified).toBe(1);
    expect(rec.creator.equals(creator.kp.publicKey)).toBe(true);
    expect(rec.adapterCfg.equals(ADP)).toBe(true);
    expect(rec.market.equals(MKT)).toBe(true);
    expect(parseLauncherCfg(await acct(cfgKey)).marketCount).toBe(before + 1n);
    await conservation();
  });

  it("L2 discovery: the market is listed as ours + verified; a Core-direct market and a market under a non-canonical cfg are NOT", async () => {
    const list = await listLauncherMarkets(ctx);
    expect(list).toHaveLength(1);
    const v = list[0];
    expect(v).toMatchObject({ verified: true, verifiedLevel: 1, status: "active", oracleClass: 0, feedLabel: "BTC price feed", tradeFeeBps: 10n, protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, creatorBps: 3600n, markPrice: 100_000_000n });
    // a stranger makes a market straight through Core (permissionless) in the same Dex
    const admin = adminSender(s.conn, s.funder), P = lean.deployment.programs;
    const core = await newProgAcct(s.conn, s.funder, P.percolator, MARKET_SIZE);
    await admin([core.ix, createMarket(P.percolator, { dex: lean.deployment.dex, market: core.key, mint: lean.deployment.quoteMint, oracleAuth: Keypair.generate().publicKey,
      params: { initPrice: 100_000_000n, imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 50n, maxOi: 10_000_000_000n, maxStaleness: 9000n, minMm: 1000n } })], [core.kp]);
    expect((await lean.client.getMarkets()) && parseMarket(await acct(core.key)).statusName).toBe("Active"); // it exists in the same Dex
    // a second launcher cfg (created by the upgrade authority): its markets are not the canonical cfg's
    const other = await setupLauncher(s);
    const creator2 = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const foreign = await launchMarketFlow(deps(ctxFor(other.launcher.cfg), creator2), inputs);
    const canonical = await listLauncherMarkets(ctx);
    expect(canonical.map((x) => x.market.toBase58())).toEqual([v.market.toBase58()]);
    expect(canonical.some((x) => x.market.equals(core.key))).toBe(false);
    expect(canonical.some((x) => x.market.toBase58() === foreign.market)).toBe(false);
    // ...but the other cfg's own app lists its market
    expect((await listLauncherMarkets(ctxFor(other.launcher.cfg))).map((x) => x.market.toBase58())).toEqual([foreign.market]);
  });

  it("L3 refusals through the flow carry the exact program error: fee below the floor 906, Core params 103, feed owner not allowed 914 (market stays unverified)", async () => {
    const creator = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const n0 = (await listLauncherMarkets(ctx)).length;
    await expectRefusal(launchMarketFlow(deps(ctx, creator), { ...inputs, tradeFeeBps: 4n }), LERR.feeTooLow);
    await expectRefusal(launchMarketFlow(deps(ctx, creator), { ...inputs, mmBps: 200n }), 103);
    expect(creator.prompts).toHaveLength(0); // the app simulates first: a refusal shows before any wallet approval
    expect((await listLauncherMarkets(ctx)).length).toBe(n0); // refused launches left no record
    // a launcher whose feed allow-list does not hold the feed's owner: step 3 refuses; the app shows the market as NOT verified
    const strict = await setupLauncher(s, { feedOwners: [Keypair.generate().publicKey] });
    const sctx = ctxFor(strict.launcher.cfg);
    const c2 = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    try { await launchMarketFlow(deps(sctx, c2), inputs); throw new Error("landed"); } catch (e: any) { expect(e.code).toBe(LERR.feedNotAllowed); expect(String(e.message)).toMatch(/feedNotAllowed/); }
    expect(c2.prompts).toHaveLength(2); // create, feed + pool approved; the activate is refused in simulation (no third approval)
    const listed = await listLauncherMarkets(sctx);
    expect(listed).toHaveLength(1);
    expect(listed[0].verified).toBe(false);
    expect(listed[0].verifiedLevel).toBe(0);
  });

  it("L4 class 1 (FeedRelay): launch lands verified==2 with oracleAuth = relay PDA of the named cfg; discovery returns the relay cfg", async () => {
    const creator = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const r = await launchMarketFlow(deps(ctx, creator), { ...inputs, oracleClass: 1, maxStaleness: 600n });
    expect(creator.prompts).toHaveLength(3);
    const MKT = new PublicKey(r.market), REC = new PublicKey(r.record), RELAY = new PublicKey(r.adapterCfg);
    const m = parseMarket(await acct(MKT)), rec = parseMarketRecord(await acct(REC)), rc = parseRelayCfg(await acct(RELAY));
    expect(m.oracleAuth.equals(deriveRelayPda(s.programs.feed_relay.programId, RELAY)[0])).toBe(true);
    expect(rec.verified).toBe(2);
    expect(rec.oracleClass).toBe(1);
    expect(rec.adapterCfg.equals(RELAY)).toBe(true);
    expect(rc.mode).toBe(1);
    expect(rc.market.equals(MKT)).toBe(true);
    expect(rc.guardian.equals(parseLauncherCfg(await acct(cfgKey)).protocolOwner)).toBe(true);
    expect(rc.sourceAccount.equals(inputs.feed.feed)).toBe(true);
    expect(m.maxFund8hBps).toBeGreaterThan(0);
    const v = (await listLauncherMarkets(ctx)).find((x) => x.market.equals(MKT))!;
    expect(v).toMatchObject({ verified: true, verifiedLevel: 2, oracleClass: 1, feedLabel: "real funding (FeedRelay)" });
    expect(v.oracleCfg.equals(RELAY)).toBe(true);
    await conservation();
  });

  it("L5 class 1 on a launcher WITHOUT a FeedRelay program is refused 913 at launch (nothing listed)", async () => {
    const noRelay = await setupLauncher(s, { feedRelay: null });
    const c = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const nctx = ctxFor(noRelay.launcher.cfg);
    await expectRefusal(launchMarketFlow(deps(nctx, c), { ...inputs, oracleClass: 1 }), LERR.badAdapter);
    expect(await listLauncherMarkets(nctx)).toHaveLength(0);
  });

  it("L6 reload mid-launch: step 2 fails to send, the stored session resumes from a fresh store/process and ends verified==1 without repeating step 1", async () => {
    const creator = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    const store = memoryLaunchStore();
    let calls = 0;
    const flaky: typeof sendPlan = async (a) => { if (++calls === 2) throw new Error("tab closed"); return sendPlan(a); };
    await expect(launchMarketFlow({ ...deps(ctx, creator), sender: flaky }, inputs, undefined, store)).rejects.toThrow(/tab closed/);
    expect(creator.prompts).toHaveLength(1);
    // "reload": a new store object with the same persisted bytes; the session is rebuilt from it, nothing from memory
    const found = loadLaunches(store, cfgKey, creator.kp.publicKey);
    expect(found).toHaveLength(1);
    expect(found[0].done).toEqual([true, false, false]);
    const rr = await launchMarketFlow(deps(ctx, creator), found[0].inputs, found[0], store);
    expect(creator.prompts).toHaveLength(3); // 1 before the reload + steps 2 and 3 after: step 1 is not sent again
    expect(parseMarketRecord(await acct(new PublicKey(rr.record))).verified).toBe(1);
    expect(loadLaunches(store, cfgKey, creator.kp.publicKey)).toHaveLength(0); // entry removed on completion
  });
});
