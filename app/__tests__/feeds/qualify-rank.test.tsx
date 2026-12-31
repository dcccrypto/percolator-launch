/**
 * The start page of /create offers tokens by what was traded today as well as by what is in their pools, and shows
 * both numbers. Pools are a gate before this (`minLiquidityUsd`), so here they only keep a token whose pools are thin
 * from leading on trading alone; and the trading is Jupiter's organic figure, so wash trading does not buy a place.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { rankOf } from "@/lib/feeds/tokens";
import { liqDampener } from "@/lib/trending-tokens";
import type { TokenResult } from "@/lib/feeds/client";
// the component is imported inside the test, after the client is mocked: importing it here would
// pull the real `qualifyingTokens` in first

const token = (o: Partial<TokenResult> & { mint: string }): TokenResult => ({
  symbol: "T", name: "Token", icon: null, decimals: 6, priceUsd: 1, liquidityUsd: 100_000, holders: 100, ageHours: 100,
  check: { status: "ok", tier: null, flags: [], reasons: [] }, ...o,
});

describe("the start page weighs trading as well as pools", () => {
  it("orders by what was traded, not by what is in the pools", () => {
    const traded = { volume24hUsd: 900_000, liquidityUsd: 200_000 };
    const deep = { volume24hUsd: 20_000, liquidityUsd: 9_000_000 };
    // the deeper pools are 45x the other's; the busier token still leads, because pools are not a reward here
    expect(rankOf(traded)).toBeGreaterThan(rankOf(deep));
  });

  it("damps a token whose pools are thin, so trading alone cannot carry it", () => {
    // the same trading, one on pools under the reference and one above it
    const thin = { volume24hUsd: 500_000, liquidityUsd: 5_000 };
    const solid = { volume24hUsd: 500_000, liquidityUsd: 500_000 };
    expect(rankOf(thin)).toBeLessThan(rankOf(solid));
    // and the damping is the trending list's own weight, not a second rule of this page's
    expect(rankOf(thin)).toBe(500_000 * liqDampener(5_000));
  });

  it("neither half decides alone: enough of a lead in trading still wins against deeper pools", () => {
    const busyThin = { volume24hUsd: 4_000_000, liquidityUsd: 10_000 };
    const quietDeep = { volume24hUsd: 100_000, liquidityUsd: 1_000_000 };
    expect(rankOf(busyThin)).toBeGreaterThan(rankOf(quietDeep));
  });

  it("a token Jupiter gives no figure for sits at the back and does not drop out", () => {
    expect(rankOf({ volume24hUsd: null, liquidityUsd: 5_000_000 })).toBe(0);
    expect(rankOf({ volume24hUsd: 1, liquidityUsd: 1_000 })).toBeGreaterThan(rankOf({ volume24hUsd: null, liquidityUsd: 5_000_000 }));
  });
});

// one render for both rows: `useSWR` keeps its answer under one key for the whole file, so two
// renders would show the first one's tokens
describe("the row shows both numbers", () => {
  afterEach(() => { cleanup(); vi.resetModules(); vi.restoreAllMocks(); });

  it("shows what is in the pools and what was traded today, and the pools alone when there is no figure", async () => {
    vi.doMock("@/lib/feeds/client", async (orig) => ({
      ...(await orig<typeof import("@/lib/feeds/client")>()),
      qualifyingTokens: async () => [
        token({ mint: "Mint1111111111111111111111111111111111111111", symbol: "AAA", liquidityUsd: 544_000, volume24hUsd: 1_200_000 }),
        token({ mint: "Mint2222222222222222222222222222222222222222", symbol: "BBB", liquidityUsd: 310_000, volume24hUsd: null }),
      ],
    }));
    vi.resetModules();
    const { CreateStart: Fresh } = await import("@/components/lean/addons/CreateStart");
    render(<Fresh onPick={() => {}} hasMarket={() => false} latest={[]} />);

    await screen.findByTestId("start-token-traded-Mint1111111111111111111111111111111111111111");
    const rows = within(screen.getByTestId("start-qualifying"));

    // both rows say what is in their pools (the column is named "Liquidity", so no row says it again)
    expect(rows.getByTestId("trending-Mint1111111111111111111111111111111111111111").textContent).toContain("$544K");
    expect(rows.getByTestId("trending-Mint2222222222222222222222222222222222222222").textContent).toContain("$310K");
    // only the one with a figure says what was traded
    expect(rows.getAllByText(/traded$/).length).toBe(1);
    expect(screen.queryByTestId("start-token-traded-Mint2222222222222222222222222222222222222222")).toBeNull();
  });
});
