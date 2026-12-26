// @vitest-environment node
/**
 * Repro & control for aw3-app-last-1226-08:
 * SortHeader.tsx:14 sorts "Mark" by raw contract markPrice (`Number(it.markPrice)`), ignoring
 * `unitExp` / `tokensPer(it)`. On /markets, rows display the per-token price (`tokenPxText` =
 * `markPrice / tokensPer`), so a scaled token like 1000BONK (mark $0.02 per 1,000 BONK ->
 * displayed $0.00002) sorts ABOVE a $0.01 token with unitExp 0 when sorting Mark high-to-low.
 */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { sortMarkets } from "@/components/lean/app/markets/SortHeader";
import { tokenPxText, tokenUsd, tokensPer } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const NO_FIGS = { change: () => null, volume: () => null };

function item(name: string, markPrice: bigint, unitExp: number): MarketItem {
  return {
    address: Keypair.generate().publicKey,
    marketId: 1,
    symbol: name,
    markPrice,
    unitExp,
    funding: { kind: "none" },
    limits: null,
    margins: null,
    official: false,
  } as unknown as MarketItem;
}

describe("aw3-08: /markets Mark sort ignores unitExp (per-token display price)", () => {
  it("REPRO: sorting Mark high-to-low places displayed $0.00002 (1000BONK) above displayed $0.01 (WIF)", () => {
    const sol = item("SOL", 150_000_000n, 0);          // $150.00 per token
    const wif = item("WIF", 10_000n, 0);               // $0.01 per token
    const bonk = item("1000BONK", 20_000n, -9);        // $0.02 per 1000 BONK -> $0.00002 per BONK!

    // Verify what /markets actually displays to the user:
    expect(tokensPer(bonk)).toBe(1000n);
    expect(tokenUsd(wif.markPrice, tokensPer(wif))).toBeCloseTo(0.01, 6);
    expect(tokenUsd(bonk.markPrice, tokensPer(bonk))).toBeCloseTo(0.00002, 8);
    expect(tokenPxText(wif.markPrice, tokensPer(wif))).toMatch(/^\$0\.01/);
    expect(tokenPxText(bonk.markPrice, tokensPer(bonk))).toMatch(/^\$0\.00002/);

    const sorted = sortMarkets([bonk, wif, sol], { key: "price", down: true }, NO_FIGS);
    // Expected descending order by displayed Mark price: SOL ($150) > WIF ($0.01) > 1000BONK ($0.00002)
    expect(sorted.map((x) => x.symbol)).toEqual(["SOL", "WIF", "1000BONK"]);
  });

  it("CONTROL: unscaled tokens (unitExp -6 / 0 -> tokensPer 1) sort in true Mark price order", () => {
    const sol = item("SOL", 150_000_000n, -6);
    const wif = item("WIF", 10_000n, -6);
    const cheap = item("CHEAP", 5_000n, -6);

    const sorted = sortMarkets([cheap, sol, wif], { key: "price", down: true }, NO_FIGS);
    expect(sorted.map((x) => x.symbol)).toEqual(["SOL", "WIF", "CHEAP"]);
  });
});
