// @vitest-environment node
/**
 * Devnet smoke 2026-12-10 (wrapper 5NGgnU2j): Earn deposit (75) and collect (77, plus its tag-5 valuation crank)
 * on the preview's "SOL" vault failed with a bare InvalidAccountData. The vault's market G2wipz3k (and 2298qSZP,
 * PUMP, GATO, GLITCH, PENGU) is a 4,059-byte variant-B account. Every wrapper since 30081c90 (variant D, 4,107 B)
 * refuses it in validate_market_dynamic_len until tag 126 migrates it, so no Earn transaction on it can land.
 * The app read the bytes fine (variant B still decodes) and sent the transaction anyway; the user saw
 * "Something went wrong". These tests pin: a retired-layout market is classified as such, and the Earn plan
 * refuses it before anything is simulated or signed, with copy that says why.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { earnTxPlan, type EarnP3Context } from "@/lib/limits/earn-ixs";
import { earnMarketLayout } from "@/lib/limits/earn-market-layout";
import { COPY as LIMITS_COPY } from "@/lib/limits/copy";

// First 16 bytes of the live devnet market G2wipz3k (magic "PERCV16\0" LE, VERSION 19, kind 1 Market).
const HEADER = Uint8Array.from(Buffer.from("00363156435245501300010701000000", "hex"));
const market = (len: number) => {
  const d = new Uint8Array(len);
  d.set(HEADER, 0);
  return d;
};

describe("earnMarketLayout", () => {
  it("4,059 B (variant B, live pre-migrate devnet markets) is retired", () => {
    expect(earnMarketLayout(market(4059))).toBe("retired");
  });
  it("4,043 B (variant C) is retired", () => {
    expect(earnMarketLayout(market(4043))).toBe("retired");
  });
  it("4,107 B (variant D, what the deployed wrapper reads) is current", () => {
    expect(earnMarketLayout(market(4107))).toBe("current");
  });
  it("a 2-slot variant-D market (4107 + 2725) is current", () => {
    expect(earnMarketLayout(market(4107 + 2725))).toBe("current");
  });
  it("unknown bytes claim nothing: null, short, wrong kind, unknown length", () => {
    expect(earnMarketLayout(null)).toBeNull();
    expect(earnMarketLayout(new Uint8Array(8))).toBeNull();
    const portfolio = market(10607);
    portfolio[10] = 2;
    expect(earnMarketLayout(portfolio)).toBeNull();
    expect(earnMarketLayout(market(4100))).toBeNull();
  });
});

const ctx = (over: Partial<EarnP3Context> = {}): EarnP3Context => ({
  bound: true,
  vaultLpState: new PublicKey("T96MtU674YvKSJsKo2LFPhvYTtVK2HpjBNx2M9h6Xni"),
  lpPortfolio: new PublicKey("AQrkaszokfMXpEYHuA2AUvTXURHuaLNGdygkVQMT5aEe"),
  harvestable: 0n,
  registryShares: 1n,
  mode: 0,
  ...over,
});

describe("earnTxPlan on a retired-layout market", () => {
  it("deposit (75) is refused before anything is sent", () => {
    expect(earnTxPlan(75, ctx({ marketLayout: "retired" }))).toEqual({ ok: false, reason: "market-layout-retired" });
  });
  it("collect (77) is refused before anything is sent", () => {
    expect(earnTxPlan(77, ctx({ marketLayout: "retired" }))).toEqual({ ok: false, reason: "market-layout-retired" });
  });
  it("a non-bound vault on a retired market is refused too", () => {
    expect(earnTxPlan(75, ctx({ bound: false, marketLayout: "retired" }))).toEqual({ ok: false, reason: "market-layout-retired" });
  });
  it("CONTROL current layout: the bound plan is unchanged", () => {
    const p = earnTxPlan(75, ctx({ marketLayout: "current" }));
    expect(p.ok).toBe(true);
  });
  it("CONTROL layout unknown (read failed): unchanged, the program stays the judge", () => {
    expect(earnTxPlan(75, ctx({ marketLayout: null })).ok).toBe(true);
    expect(earnTxPlan(75, ctx()).ok).toBe(true);
  });
  it("the refusal has user copy that says nothing was sent", () => {
    const copy = (LIMITS_COPY.earnPlanBlocked as Record<string, string>)["market-layout-retired"];
    expect(copy).toMatch(/Nothing was sent/);
  });
});
