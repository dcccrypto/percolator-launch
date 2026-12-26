/** A market with a stale oracle counts as paused; a live one does not; unknown age claims nothing. */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { isMarketPaused } from "@/lib/engine/market-paused";

const mk = (symbol: string, age: bigint | null, max = 600n, status: "active" | "winddown" = "active") => ({
  id: symbol, symbol, address: Keypair.generate().publicKey, status, markPrice: 1_000_000n, oracleAgeSlots: age, maxStalenessSlots: max,
  imBps: 1000n, mmBps: 500n, tradeFeeBps: 5n, oiLong: 0n, oiShort: 0n,
});

describe("isMarketPaused", () => {
  it("true only for an active market older than maxStaleness", () => {
    expect(isMarketPaused(mk("A", 601n))).toBe(true);
    expect(isMarketPaused(mk("A", 600n))).toBe(false);
    expect(isMarketPaused(mk("A", null))).toBe(false);
    expect(isMarketPaused(mk("A", 9999n, 0n))).toBe(false);
    expect(isMarketPaused(mk("A", 9999n, 600n, "winddown"))).toBe(false);
  });
});
