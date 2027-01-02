/** @vitest-environment jsdom */
/** The trending card stays on the page: on its way, with nothing in it and when it could not be loaded it says which, and gives the next step. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig, useSWRConfig } from "swr";
import { TrendingTokens } from "@/components/lean/addons/TrendingTokens";

const mint = "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82";
const token = { mint, symbol: "BOME", name: "BOOK OF MEME", priceUsd: 0.0004512, change24h: 9.87, liquidityUsd: 8_600_000, check: { status: "ok", flags: [], reasons: [] } };
const json = (x: object, status = 200) => new Response(JSON.stringify(x), { status });
const show = (over: { compact?: boolean; has?: boolean } = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}><TrendingTokens compact={over.compact} hasMarket={() => !!over.has} action={() => <button type="button">Launch</button>} /></SWRConfig>,
);
const launch = () => screen.queryByTestId("trending-launch")?.getAttribute("href") ?? null;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the trending card has words for every state", () => {
  it("while the list is on its way", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {}))); show();
    expect(screen.getByTestId("start-qualifying").textContent).toContain("Looking for tokens…"); expect(launch()).toBe("/create");
  });
  it("when none is open for a market, also when all that came have one", async () => {
    for (const [results, has] of [[[], false], [[token], true]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => json({ results }))); show({ has });
      expect((await screen.findByTestId("trending-empty")).textContent).toBe("No trending token is open for a new market right now."); expect(launch()).toBe("/create"); cleanup();
    }
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [] }))); show({ compact: true });
    expect((await screen.findByTestId("trending-empty")).textContent).toContain("You can still search for one above."); expect(launch()).toBeNull();
  });
  it("when not every token could be checked it does not say that none is open", async () => {
    const words = "Not all trending tokens could be checked just now, so there is none to show yet.";
    for (const [results, has] of [[[], false], [[token], true]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => json({ results, unchecked: true }))); show({ has });
      expect((await screen.findByTestId("trending-empty")).textContent).toBe(words); expect(launch()).toBe("/create"); cleanup();
    }
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [], unchecked: true }))); show({ compact: true });
    expect((await screen.findByTestId("trending-empty")).textContent).toBe(`${words} You can still search for one above.`); cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [token], unchecked: true }))); show();
    expect(await screen.findByTestId(`trending-${mint}`)).toBeTruthy(); expect(screen.queryByTestId("trending-empty")).toBeNull();
  });
  it("changes what it says when a later answer, as empty as the one before, was not checked", async () => {
    let again = () => Promise.resolve() as Promise<unknown>;
    const Again = () => { const { mutate } = useSWRConfig(); again = () => mutate("qualifying-tokens"); return null; };
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [] })));
    render(<SWRConfig value={{ provider: () => new Map() }}><TrendingTokens hasMarket={() => false} action={() => null} /><Again /></SWRConfig>);
    expect((await screen.findByTestId("trending-empty")).textContent).toContain("No trending token is open");
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [], unchecked: true })));
    await act(async () => { await again(); });
    expect(screen.getByTestId("trending-empty").textContent).toContain("could be checked just now");
  });
  it("when it could not be loaded, and Try again asks again", async () => {
    for (const bad of [() => json({ error: "Not available right now." }, 503), () => { throw new TypeError("network"); }, () => json({ nonsense: true })]) {
      const f = vi.fn(async () => bad() as Response); vi.stubGlobal("fetch", f); show();
      expect((await screen.findByTestId("trending-failed")).textContent).toContain("could not be loaded"); expect(launch()).toBe("/create"); expect(screen.queryByTestId("trending-empty")).toBeNull();
      f.mockImplementation(async () => json({ results: [token] }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
      expect(await screen.findByTestId(`trending-${mint}`)).toBeTruthy(); cleanup();
    }
  });
});
describe("a price from an earlier look", () => {
  it("stands with the time it is from, and a price of the last look stands alone", async () => {
    const other = "So11111111111111111111111111111111111111112", then = new Date(2027, 0, 1, 14, 5).getTime();
    vi.stubGlobal("fetch", vi.fn(async () => json({ results: [token, { ...token, mint: other, symbol: "OLD", priceAt: then }] }))); show();
    expect((await screen.findByTestId(`trending-${other}`)).textContent).toMatch(/from .*0?2:05|from 14:05/);
    expect(screen.getByTestId(`trending-${mint}`).textContent).not.toContain("from ");
  });
});
