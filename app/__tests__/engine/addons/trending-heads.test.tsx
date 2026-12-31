/** @vitest-environment jsdom */
/** The start page's list of trending tokens names its figures at the top, as the live markets above it do; so does the create page's short list. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";

const look = vi.hoisted(() => ({ tokens: vi.fn() }));
vi.mock("@/lib/feeds/client", async (real) => ({ ...(await real<object>()), qualifyingTokens: look.tokens }));

import { TrendingTokens } from "@/components/lean/addons/TrendingTokens";

const mint = "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82";
const token = { mint, symbol: "BOME", name: "BOOK OF MEME", priceUsd: 0.0004512, change24h: 9.87, liquidityUsd: 8_600_000, check: { status: "ok", flags: [] } };
const show = (compact?: boolean) => render(
  <SWRConfig value={{ provider: () => new Map() }}><TrendingTokens compact={compact} hasMarket={() => false} action={() => <button type="button">Launch</button>} /></SWRConfig>,
);
afterEach(() => { cleanup(); look.tokens.mockReset(); });

describe("trending tokens without a market: names of the columns", () => {
  it("names each figure once, in the order of the row", async () => {
    look.tokens.mockResolvedValue([token]); show();
    const row = (await screen.findByTestId(`trending-${mint}`)).textContent!;
    const names = [...screen.getByTestId("trending-heads").querySelectorAll("span")].filter((s) => !s.children.length && s.textContent).map((s) => s.textContent);
    expect(names).toEqual(["Token", "Price", "24h", "Liquidity"]);
    const at = ["BOME", "$0.0004512", "+9.87%", "$8.6M"].map((w) => row.indexOf(w));
    expect(at.every((n) => n >= 0)).toBe(true); expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(screen.getByTestId("trending-heads-phone").textContent).toBe("TokenPrice/24hLiquidity"); // where the wide row has no room
  });
  it("the names are there while the tokens load, and go with an empty list", async () => {
    let answer!: (t: object[]) => void; look.tokens.mockReturnValue(new Promise((r) => { answer = r; })); show();
    expect(screen.getByTestId("trending-heads")).toBeTruthy();
    answer([]); await vi.waitFor(() => expect(screen.queryByTestId("trending-heads")).toBeNull());
  });
  it("a later look that fails or says nothing leaves the list on the page", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      look.tokens.mockResolvedValue([token]); show();
      await screen.findByTestId(`trending-${mint}`);
      look.tokens.mockResolvedValue([]); // what the client gives for a request that failed
      await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
      expect(look.tokens.mock.calls.length).toBeGreaterThan(1);
      expect(screen.queryByTestId(`trending-${mint}`)).toBeTruthy();
      look.tokens.mockResolvedValue([{ ...token, symbol: "NEWER" }]); // and it goes on looking
      await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
      expect(screen.getByTestId(`trending-${mint}`).textContent).toContain("NEWER");
    } finally { vi.useRealTimers(); }
  });
  it("the create page's short list names them too, and no row says it a second time", async () => {
    look.tokens.mockResolvedValue([token]); show(true);
    expect((await screen.findByTestId(`trending-${mint}`)).textContent).not.toContain("pool");
    expect(screen.getByTestId("trending-heads").textContent).toBe("TokenPrice/24hLiquidity");
  });
});
