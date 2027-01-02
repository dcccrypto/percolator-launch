// @vitest-environment happy-dom
/** What a first visitor on a phone reads (390 px): the position card, the two buttons before the page's code is there, the faucet wall, the price of a market just launched. */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";

const h = vi.hoisted(() => ({ state: "stopped" as "stopped" | "live" }));
vi.mock("@/lib/live/page-price", () => ({ usePagePrice: () => ({ px: 25_702n, state: h.state, from: "chain", fills: null }), useDirection: () => ({ dir: null, turn: 0 }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, info: { quoteMint: new PublicKey("11111111111111111111111111111111") }, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanAccount: () => ({ wallet: null, tokenBalance: null, refresh: () => {} }),
  useLeanAppFaucet: () => ({ enabled: true, checked: true, busy: false, msg: null, claim: async () => {} }),
  useLeanMarkets: () => ({ items: [], loaded: true, error: null }),
}));

import { Card } from "@/components/lean/app/terminal/Phone";
import { TradeFrame } from "@/components/lean/app/trade/TradeFrame";
import LeanFaucet from "@/components/lean/app/pages/LeanFaucet";
import { PagePrice } from "@/lib/live/PagePrice";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); });

const address = new PublicKey("So11111111111111111111111111111111111111112");
/** $80 in at 1x, a second later: -$0.88, of which $0.87 is what getting in cost */
const row = (net: bigint) => ({
  key: "k", item: { address, markPrice: 25_702n, unitExp: 0 }, name: "POPCAT", side: "long" as const, leverX10: 10, size: null, notional: 79_110_000n, pnl: null, mm: null, core: null, health: null,
  entry: 25_965n, live: { state: "live" as const, px: 25_702n }, since: { pnl: net, bps: -111n },
  parts: { priceMove: net + 870_000n, entryCost: 790_000n, fee: 80_000n, funding: 0n, net, paid: 79_110_000n },
});
const card = (net: bigint) => render(<Card r={row(net) as never} asked={false} onClose={() => {}} />);

describe("the position card on a phone", () => {
  it("names the two prices, and says under the loss how much of it is the cost to open", () => {
    card(-880_000n);
    expect(screen.getByTestId("lean-position-strip").textContent).toMatch(/In at \$0\.025965 →\s+now\s+\$0\.025702/);
    expect(screen.getByTestId("phone-cost").textContent).toBe("$0.87 of it is the cost to open");
  });
  it.each([["a smaller loss than the cost", -500_000n], ["a gain", 2_000_000n]])("with %s it does not say 'of it'", (_, net) => {
    card(net); expect(screen.getByTestId("phone-cost").textContent).toBe("includes $0.87 cost to open");
  });
  it("says nothing of a cost that is not known", () => {
    const r = row(-880_000n); render(<Card r={{ ...r, parts: { ...r.parts, entryCost: null } } as never} asked={false} onClose={() => {}} />);
    expect(screen.queryByTestId("phone-cost")).toBeNull();
  });
});

describe("the two buttons before the page's code is there", () => {
  it("say up and down on the phone, as they will; the desktop box keeps the one word", () => {
    const at = document.createElement("div"); at.innerHTML = renderToStaticMarkup(<TradeFrame />);
    expect([...at.querySelectorAll('[data-early-side]')].map((b) => b.textContent)).toEqual(["Long · up", "Short · down", "Long", "Short"]);
  });
});

describe("the faucet wall", () => {
  it("links to the how-to", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    render(<LeanFaucet />);
    expect(screen.getByTestId("lean-faucet-connect").querySelector('a[href="/try"]')!.textContent).toBe("How to try it");
  });
});

describe("the price of a market that has had no live price yet", () => {
  const price = (age: bigint) => render(<PagePrice it={{ address, markPrice: 25_702n, unitExp: 0, nowSlot: 10_000n, launchSlot: 10_000n - age } as never} />);
  const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  beforeEach(() => { vi.useFakeTimers(); h.state = "stopped"; });
  it("just launched: it is starting for its first minute, and stopped after it", async () => {
    price(100n); await wait(5_000);
    expect(screen.getByTestId("lean-live-starting").textContent).toBe("Live price starting. This is the price on chain."); expect(screen.queryByTestId("lean-live-stopped")).toBeNull();
    await wait(57_000);
    expect(screen.queryByTestId("lean-live-starting")).toBeNull(); expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
  });
  it("an older market says stopped at once", async () => {
    price(5_000n); await wait(5_000);
    expect(screen.queryByTestId("lean-live-starting")).toBeNull(); expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
  });
  it("a price that was live and went is stopped, however young the market", async () => {
    h.state = "live"; const r = price(100n); h.state = "stopped";
    r.rerender(<PagePrice it={{ address, markPrice: 25_702n, unitExp: 0, nowSlot: 10_001n, launchSlot: 9_900n } as never} />); await wait(5_000);
    expect(screen.queryByTestId("lean-live-starting")).toBeNull(); expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
  });
});
