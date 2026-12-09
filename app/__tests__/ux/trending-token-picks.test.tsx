/** ux-1209 F6: the empty create wizard offers trending tokens without a market as one-tap picks. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const tok = (symbol: string, mint: string, score: number) => ({ mint, symbol, name: symbol, logoUrl: null, dexId: "pumpswap", chartUrl: "", source: "geckoterminal", priceUsd: 1, marketCapUsd: 1, liquidityUsd: 10000, score1h: score, score24h: score });
const data = { tokens: [tok("ALM", "BqAxNGA9h6Aib8ByZTg4tre3v98iH3vijMceF568pump", 9), tok("SOLX", "So11111111111111111111111111111111111111112", 8), tok("GOLD", "LRxbtkvPfpctgR6MS52MAwtobrCCY9KiJgKMmpPpump", 7)], generatedAt: "", sourceEmpty: false, sources: {} };
vi.mock("swr", () => ({ default: () => ({ data }) }));
const stats = { loading: false };
vi.mock("@/hooks/useAllMarketStats", () => ({ useAllMarketStats: () => (stats.loading ? { statsMap: new Map(), loading: true, error: null } : { statsMap: new Map([["x", { mainnet_ca: "So11111111111111111111111111111111111111112" }]]), loading: false, error: null }) }));

import { TrendingTokenPicks } from "@/components/create/TrendingTokenPicks";

describe("TrendingTokenPicks (F6)", () => {
  it("council r1 #9: offers nothing while the market list is still loading (a listed token must not read 'no market yet')", () => {
    stats.loading = true;
    try {
      const { container } = render(<TrendingTokenPicks onPick={vi.fn()} />);
      expect(container.textContent).toBe("");
    } finally { stats.loading = false; }
  });
  it("lists trending tokens that have no market yet, and a tap hands over the mint", () => {
    const onPick = vi.fn();
    render(<TrendingTokenPicks onPick={onPick} />);
    const picks = screen.getAllByTestId("wizard-trending-pick").map((b) => b.textContent);
    expect(picks).toContain("ALM");
    expect(picks).toContain("GOLD");
    expect(picks).not.toContain("SOLX"); // already has a market
    fireEvent.click(screen.getByText("GOLD"));
    expect(onPick).toHaveBeenCalledWith("LRxbtkvPfpctgR6MS52MAwtobrCCY9KiJgKMmpPpump");
  });
});
