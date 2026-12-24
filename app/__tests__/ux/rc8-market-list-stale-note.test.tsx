/**
 * RC8.4 (DOM): when /api/markets answers from its last good copy the list says so with the copy's time;
 * a live list shows nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MarketListStaleNote, marketListStaleText } from "@/components/layout/MarketListStaleNote";
import { fetchMarketsList, resetMarketListAsOf, resetMarketsListClient } from "@/lib/markets-list-client";

afterEach(() => { vi.restoreAllMocks(); resetMarketListAsOf(); resetMarketsListClient(); });
const reply = (body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));

describe("market list staleness marker", () => {
  it("shows 'Market list from HH:MM — refreshing' for a last-good list and clears on a live one", async () => {
    const at = Date.UTC(2026, 11, 11, 9, 5);
    render(<MarketListStaleNote />);
    expect(screen.queryByTestId("market-list-stale")).toBeNull();
    reply({ markets: [], listAsOf: at });
    await fetchMarketsList();
    await waitFor(() => expect(screen.getByTestId("market-list-stale").textContent).toBe(marketListStaleText(at)));
    expect(screen.getByTestId("market-list-stale").textContent).toMatch(/^Market list from \d{2}:\d{2}.* refreshing$/);
    resetMarketsListClient();
    reply({ markets: [] });
    await fetchMarketsList();
    await waitFor(() => expect(screen.queryByTestId("market-list-stale")).toBeNull());
  });
});
