// @vitest-environment node
/**
 * Real-program repro + control for Idea #8 (`hostile-06` bypass on verified Pyth markets!):
 * The `hostile-06` fix (`token-costs.ts`, `views/read.ts:236`, `useSeat.ts:216`) ONLY checks
 * `costsNoMore` and `poolCostsNoMore` on user-token markets (`!r.verified` / `it.mint`).
 * On REAL `launcher.so` + `feed_relay.so` + `percolator.so` + `risk_controller.so`:
 * Anybody can launch a VERIFIED Pyth market (against an existing registered Pyth feed, permissionless
 * `launchMarket` + `activate` + `initRisk`) with `imBps = 9000` (90%), `mmBps = 500` (5%),
 * `tradeFeeBps = 500` (5%), `spreadBps = 7500` (75%)!
 *  - `launcher.so` ACCEPTS `launchMarket` + `activate` (`verified = 2`)!
 *  - `risk_controller.so` ACCEPTS `initRisk` with `spreadBps = 7500` (75%)!
 *  - `readMarketItems` + `visibleItems` LIST IT with `unlisted: undefined` (visible to ALL traders)!
 *  - `listLauncherMarkets` LISTS IT as `verified: true`!
 *  - `useSeat.trade` SIGNS ORDERS FOR IT (`it.mint === undefined`, `it.unlisted === false`)!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { MARKET_SIZE, PORTFOLIO_SIZE, depositCollateral, insInitPool, companions } from "@percolator/lean";
import { realWorld, SDK, U } from "../engine/addons/real-world";
import { readMarketItems, visibleItems } from "@/lib/engine/addons/views/read";
import { listLauncherMarkets } from "@/lib/engine/addons/launcher/reads";
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { invalidateReads } from "@/lib/engine/poll";

const { launcher: L, feedRelay: F, riskController: R } = companions;
const PRICE = 100n * U;
const COOL = 150n, DELAY = 4_500n;

afterEach(() => { invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw2-16: Real-program hostile VERIFIED Pyth market (90% IM, 75% spread) bypasses hostile-06 fix completely", () => {
  it("control: honest verified Pyth market (spread 0.2%, IM 10%) is listed and visible", async () => {
    const s = await realWorld("verified", PRICE);
    const { x, ctx } = s;
    const before = visibleItems(await readMarketItems(ctx, null), null);
    const honest = before.find((m) => m.address.equals(x.market));
    expect(honest).toBeDefined();
    expect(honest!.unlisted).toBeUndefined();
    expect(honest!.limitsInput!.cfg.spreadBps).toBe(20n);
  }, 60_000);

  it("repro: permissionless verified Pyth market with 75% spread & 90% IM is listed as visible/verified by readMarketItems & listLauncherMarkets", async () => {
    const s = await realWorld("verified", PRICE);
    const { w, x, ctx } = s;

    // Attack: a stranger launches a SECOND verified Pyth market on the SAME registered Pyth feed `x.source`,
    // setting imBps = 9000 (90%), mmBps = 500 (5%), tradeFeeBps = 100 (1%), spreadBps = 7500 (75%)!
    const kp = Keypair.generate(), record = Keypair.generate(), rcfg = Keypair.generate(), attacker = Keypair.generate(), lp = Keypair.generate();
    w.fund(attacker.publicKey);
    const { launcher, feedRelay, riskController } = w.addons, percolator = w.programs.percolator;
    const [relayPda, oracleBump] = F.deriveRelayPda(feedRelay, rcfg.publicKey);
    const [splitPda, bump] = L.deriveSplitPda(launcher, record.publicKey);
    const [bufPool, bufBump] = L.deriveBufferPool(w.programs.insuranceModule, kp.publicKey, COOL, DELAY);

    w.send([
      w.fresh(record, launcher, L.MARKET_RECORD_SIZE),
      w.fresh(kp, percolator, MARKET_SIZE),
      L.launchMarket(launcher, {
        cfg: w.lcfg.publicKey, record: record.publicKey, creator: attacker.publicKey, percolator, dex: w.dex.publicKey,
        market: kp.publicKey, mint: w.mint.publicKey, oracleAuth: relayPda, splitPda, bump, bufBump,
        oracleCfg: rcfg.publicKey, oracleBump, oracleClass: 1,
        params: {
          imBps: 9000n, mmBps: 500n, maxMoveBps: 6n, maxStaleness: 600n, maxOi: 1_000_000n * U,
          fundingCfg: FUNDING_CFG,
          liqFeeBps: 50n, tradeFeeBps: 10n, minMm: 1000n, bufferAuth: bufPool,
        },
      }),
    ], [record, kp, attacker]).must();

    w.send([
      insInitPool(w.programs.insuranceModule, { payer: w.payer.publicKey, market: kp.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: percolator, cooldownSlots: COOL, withdrawDelaySlots: DELAY, poolKind: 1 }),
      w.fresh(rcfg, feedRelay, F.RELAY_CFG_SIZE),
      F.initRelay(feedRelay, {
        cfg: rcfg.publicKey, percolator, source: x.source, guardian: w.protocol.publicKey, feedOrMarket: kp.publicKey,
        params: { sourceType: F.SOURCE_PYTH_V2, mode: 1, maxSourceAge: 60n, maxConfBps: 200n, feedId: x.feedId, ewmaAlphaBps: 5000n, ewmaMaxDevBps: 200n, multBps: 10_000n, minFundDt: 10n, rootIdx: 0 },
      }),
    ], [rcfg]).must();

    w.warp(2n); w.post(x, PRICE);
    w.send([F.crank(feedRelay, { cfg: rcfg.publicKey, market: kp.publicKey, source: x.source, relayPda, percolator })]).must();

    const regIdx = L.registryIndex(w.data(w.registry.publicKey), x.source);
    w.send([L.activate(launcher, {
      cfg: w.lcfg.publicKey, record: record.publicKey, market: kp.publicKey, adapterCfg: rcfg.publicKey,
      bufPool, registry: w.registry.publicKey, legs: [{ feed: x.source, idx: regIdx }],
    })]).must();

    const [cfg] = R.deriveRiskCfg(riskController, kp.publicKey, attacker.publicKey);
    const [rcPda, rcBump] = R.deriveRcPda(riskController, cfg);
    const hostileDials = {
      spreadBps: 7500n, // 75% instant spread!! (imBps=9000 - mmBps=500 = 8500 budget!)
      lLaunch: 100n, lev: [100n, 100n, 100n] as [bigint, bigint, bigint],
      lambdaBps: 10_000n, kinkBps: 5000n, utilMaxBps: 500n,
      thr: [5000n * U, 20_000n * U, 100_000n * U] as [bigint, bigint, bigint],
      epochSlots: 100n, minAgeSlots: 0n, reportTtl: 216_000n, nFloorAtoms: 200n * U,
      venueMode: 0, attMaxTier: 1, riskAuth: attacker.publicKey, lpAuth: attacker.publicKey, riskKey: attacker.publicKey,
    };
    w.send([
      ...R.prepareCfgIxs(riskController, { market: kp.publicKey, creator: attacker.publicKey, payer: w.payer.publicKey, lamports: w.rent(R.RC_CFG_SIZE) }),
      w.fresh(lp, percolator, PORTFOLIO_SIZE),
      R.initRisk(riskController, { cfg, payer: attacker.publicKey, percolator, dex: w.dex.publicKey, market: kp.publicKey, lpPortfolio: lp.publicKey, rcPda, bump: rcBump, dials: hostileDials, launcherRecord: record.publicKey }),
      depositCollateral(percolator, { dex: w.dex.publicKey, mint: w.mint.publicKey, vault: w.vault, portfolio: lp.publicKey, depositor: attacker.publicKey, sourceToken: w.tokenAccount(attacker.publicKey, 10_000n * U), amount: 10_000n * U }),
    ], [attacker, lp]).must();

    invalidateReads();
    const afterAll = await readMarketItems(ctx, null);
    const afterVisible = visibleItems(afterAll, null);
    const launchedList = await listLauncherMarkets(ctx);
    const evilItem = afterVisible.find((m) => m.address.equals(kp.publicKey));
    const evilLauncher = launchedList.find((m) => m.market.equals(kp.publicKey));

    console.log("REPRO-16 (real-program hostile verified Pyth market):", {
      visibleInMarketsList: !!evilItem,
      unlisted: evilItem?.unlisted,
      spreadBps: evilItem?.limitsInput?.cfg.spreadBps?.toString(),
      imBps: evilItem?.margins?.imBps?.toString(),
      tradeFeeBps: evilItem?.margins?.tradeFeeBps?.toString(),
      verifiedInLauncherList: evilLauncher?.verified,
    });

    // Expected: a 75%-spread, 90%-IM hostile market MUST NOT appear in visibleItems for traders!
    expect(evilItem).toBeUndefined();
  }, 60_000);
});
