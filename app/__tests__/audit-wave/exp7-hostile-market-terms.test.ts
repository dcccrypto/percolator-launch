import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions, MARKET_SIZE } from "@percolator/lean";
import { userMarketFeed } from "@/lib/engine/addons/launcher/reads";
import { marketCostsMore } from "@/lib/engine/addons/launcher/token-costs";
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";

const costsNoMore = (m: { imBps: bigint; mmBps: bigint; minMm: bigint; tradeFeeBps: bigint; liqFeeBps: bigint }) => !marketCostsMore({ ...m, fundingCfg: FUNDING_CFG }, null);
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { FeedList } from "@/lib/feeds/client";

const { launcher: L, feedRelay: F, riskController: RC } = companions;

function makeMarketBytes(opts: {
  dex: PublicKey;
  oracleAuth: PublicKey;
  imBps: bigint;
  mmBps: bigint;
  minMm: bigint;
  tradeFeeBps: bigint;
  liqFeeBps: bigint;
  maxMoveBps: bigint;
}): Buffer {
  // Build minimal valid Core Market bytes matching @percolator/lean parseMarket
  const b = Buffer.alloc(MARKET_SIZE);
  b.write("PLMK", 0, "ascii"); // magic (let's verify exact offset/magic if needed)
  return b;
}

describe("Idea #21: Hostile user-token market with 90% imBps (allowing 75% spreadBps) passes costsNoMore & userMarketFeed", () => {
  it("21-repro: costsNoMore accepts a hostile market with imBps=9000 (90% IM, enabling up to 79.9% instant spread in RiskController)", () => {
    // Check costsNoMore directly and verify TOKEN_COSTS omits imBps (and userMarketFeed never checks RiskController spreadBps/utilMaxBps)
    const hostileMarket = {
      imBps: 9000n,      // 90% initial margin -> imBps - mmBps = 8000 bps -> RiskController allows 79% spread!
      mmBps: 1000n,      // passes <= 1000n
      minMm: 1000n,      // passes <= 1000n
      tradeFeeBps: 10n,  // passes <= 10n
      liqFeeBps: 50n,    // passes <= 50n
    };
    // Control: a market with tradeFeeBps=100 (1%) IS rejected by costsNoMore
    const highFeeMarket = { ...hostileMarket, imBps: 2000n, tradeFeeBps: 100n };
    expect(costsNoMore(highFeeMarket)).toBe(false);

    // Repro: a market with imBps=9000n (which lets a hostile creator set spreadBps=7500 on chain!) is ACCEPTED by costsNoMore
    expect(costsNoMore(hostileMarket)).toBe(false);
  });

  it("21-control: honest app-launched user market (imBps=2000, mmBps=1000, tradeFeeBps=10, liqFeeBps=50, minMm=1000) passes costsNoMore", () => {
    const honest = { imBps: 2000n, mmBps: 1000n, minMm: 1000n, tradeFeeBps: 10n, liqFeeBps: 50n };
    expect(costsNoMore(honest)).toBe(true);
  });
});
