/** A RiskController preview input that quotes an open (flat taker, open market, room left): lets panel tests exercise Buy / Sell with a price limit. */
import { PublicKey } from "@solana/web3.js";
import type { LimitsInput, RiskCfg } from "@/lib/engine/addons/views/limits";

const U = 1_000_000n, Z = PublicKey.default;
export const fixtureCfg: RiskCfg = {
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: Z, dex: Z, market: Z, lpPortfolio: Z, riskAuth: Z, lpAuth: Z, riskKey: Z, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n,
  utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 0n,
  t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 500n, rxLong: Z, rxShort: Z, padBps: 2000n, rxHeldL: 0n, rxHeldS: 0n,
};
export const fixtureLimits: LimitsInput = {
  cfg: fixtureCfg, lpEquity: 10_000n * U, lpSigned: 0n, nowSlot: 300n,
  market: { markPrice: 100n * U, imBps: 500n, mmBps: 250n, minMm: 1_000n, tradeFeeBps: 10n, liqFeeBps: 50n, fundingCfg: (3_600n << 48n) | (5n << 32n), status: 0, oiLong: 0n, oiShort: 0n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n },
};
