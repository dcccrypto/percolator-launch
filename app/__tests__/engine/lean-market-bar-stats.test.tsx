/** the market bar and the list rows show real figures, and "–" only for what is not known */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { marketName, type MarketItem } from "@/lib/engine/addons/views/read";

const day = vi.hoisted(() => ({ stats: null as null | { last: number; change24h: number; high24h: number; low24h: number }, volume: null as number | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ forMarket: () => day.stats, volumeOf: () => day.volume }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({}), useLeanAppFaucet: () => ({}), useLeanMarkets: () => ({}) }));
import { MarketBar } from "@/components/lean/app/trade/MarketBar";
import { MarketRow } from "@/components/lean/app/shared";
import { tokenDay } from "@/lib/engine/index/candles";
const bars = vi.hoisted(() => ({ rows: [] as unknown[], asked: [] as unknown[] }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: (m: unknown) => { bars.asked.push(m); return { candles: m ? bars.rows : [] }; } }));

const item = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, label: "BTC", asset: "BTC", markPrice: 50_000_000_000n, status: 0, riskCfg: Keypair.generate().publicKey, relayCfg: null, position: null, nowSlot: 1n,
  funding: { kind: "relay", rateE6: 800n } as never, limitsInput: { market: { oiLong: 2_000_000n, oiShort: 2_000_000n } } as never, limits: { maxLevX100: 1_000n, usersLong: 2_000_000n, usersShort: 1_000_000n } as never, ...o,
});
const text = (id: string) => screen.getByTestId(id).textContent;
afterEach(() => { cleanup(); day.stats = null; day.volume = null; });

describe("a token's day, from its chart's bars", () => {
  const NOW = 1_800_000_000, bar = (hAgo: number, close: number, high = close, low = close, volume = 10) => ({ timestamp: (NOW - hAgo * 3600) * 1000, open: close, high, low, close, volume });
  it("change, high, low and volume per market unit; quiet hours keep the last price; too young is not known", () => {
    expect(tokenDay([bar(30, 1), bar(25, 2), bar(20, 3, 5, 1.5), bar(3, 2.5)], 1000, NOW)).toEqual({ last: 2500, change24h: 25, high24h: 5000, low24h: 1500, volume24h: 20 });
    expect(tokenDay([bar(40, 2)], 1, NOW)).toEqual({ last: 2, change24h: 0, high24h: 2, low24h: 2, volume24h: 0 }); expect(tokenDay([bar(3, 2)], 1, NOW)).toBeNull(); expect(tokenDay([], 1, NOW)).toBeNull();
  });
  it("the bar shows them, with the price its feed agrees on; a market of our own asks for no token's bars", () => {
    const now = Date.now(), b = (h: number, close: number) => ({ timestamp: now - h * 3_600_000, open: close, high: close, low: close, close, volume: 1500 }); bars.rows = [b(25, 0.002), b(2, 0.003)]; bars.asked = [];
    render(<MarketBar it={item({ mint: "Mint", unitExp: -9, asset: "1000X", tokenPrice: { price: 3_100_000n, ageSlots: 1n, capUsd: 1n } } as never)} list={[]} nameOf={() => "X"} />);
    const head = screen.getByTestId("lean-market-header").textContent!; expect(text("lean-index")).toBe("$0.0031"); expect(head).toContain("+50.00%"); expect(text("lean-token-volume")).toBe("$1,500"); expect(screen.queryByTestId("lean-volume")).toBeNull();
    cleanup(); bars.asked = []; render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />); expect(bars.asked).toEqual([null]);
  });
});

describe("market figures", () => {
  it("a token's 24 h change in the bar is the figure its list row shows, also when its bars count the day differently", () => {
    const now = Date.now(), b = (h: number, close: number) => ({ timestamp: now - h * 3_600_000, open: close, high: close, low: close, close, volume: 1 }); bars.rows = [b(25, 0.002), b(2, 0.003)]; // +50 % by the bars
    day.stats = { change24h: -2 } as never;
    render(<MarketBar it={item({ mint: "Mint", unitExp: -9, asset: "1000X", tokenPrice: { price: 3_100_000n, ageSlots: 1n, capUsd: 1n } } as never)} list={[]} nameOf={() => "X"} />);
    const head = screen.getByTestId("lean-market-header").textContent!;
    expect(head).toContain("-2.00%"); expect(head).not.toContain("+50.00%");
    bars.rows = [];
  });
  it("index, volume, both sides of the open interest, funding per hour and per 8 hours", () => {
    day.stats = { last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 49_000 }; day.volume = 1234.4;
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
    expect(text("lean-index")).toBe("$50,010.00"); expect(text("lean-volume")).toBe("$1,234");
    expect(text("lean-oi")).toBe("$100,000 / $50,000"); expect(text("lean-funding")).toBe("+0.0100% / +0.080%");
  });
  it("not known is a dash; nothing traded is a real zero", () => {
    const { rerender } = render(<MarketBar it={item({ limitsInput: null, limits: null, funding: { kind: "none", rule: "" } })} list={[]} nameOf={() => "X"} />);
    for (const id of ["lean-index", "lean-volume", "lean-oi"]) expect(text(id)).toBe("–");
    expect(text("lean-funding")).toBe("– / –");
    day.volume = 0; rerender(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    expect(text("lean-volume")).toBe("$0");
  });
  it("a list row carries the volume and the 24 h change", () => {
    day.stats = { last: 1, change24h: -2, high24h: 1, low24h: 1 }; day.volume = 70.7;
    render(<MarketRow it={item()} name="BTC" />);
    expect(text("lean-row-volume")).toBe("$71"); expect(text("lean-row-day")).toBe("-2.00%$71"); // the phone's cell
    expect(screen.getAllByText("-2.00%").map((e) => !!e.closest('[data-testid="lean-row-day"]'))).toEqual([false, true]); // the 24 h column, then the phone's cell
  });
  it("official markets are marked and keep the plain name; one launched by a user on the same asset carries its address", () => {
    const [mine, other] = [item({ official: true }), item()];
    expect(marketName(mine, [mine, other])).toBe("BTC");
    expect(marketName(other, [mine, other])).toBe(`BTC · ${other.address.toBase58().slice(0, 4)}`);
    render(<><MarketRow it={mine} name="BTC" /><MarketRow it={other} name="BTC · x" /></>);
    expect(screen.getAllByTestId("lean-market-row").map((r) => within(r).queryByTestId("market-official") !== null)).toEqual([true, false]);
  });
  it("on a phone funding and open interest come first in the strip, before it has to be scrolled", () => {
    render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    const first = (id: string) => screen.getByTestId(id).parentElement!.className.includes("order-first");
    expect([first("lean-funding"), first("lean-oi"), first("lean-index"), first("lean-volume")]).toEqual([true, true, false, false]);
  });
});
