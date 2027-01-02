/** the market bar and the list rows show real figures, and "–" only for what is not known */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { marketName, type MarketItem } from "@/lib/engine/addons/views/read";

const day = vi.hoisted(() => ({ stats: null as null | { last: number; change24h: number; high24h: number; low24h: number }, volume: null as number | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => null }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ forMarket: () => day.stats, volumeOf: () => day.volume }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({}), useLeanAppFaucet: () => ({}), useLeanMarkets: () => ({}) }));
// what the price servers say now: null = as the hook itself has it (no servers here)
const servers = vi.hoisted(() => ({ says: null as null | { px: bigint; state: "live" } }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (orig) => { const real = await orig<typeof import("@/hooks/lean/addons/useLivePrice")>(); return { ...real, useLivePrice: (it: never) => { const v = real.useLivePrice(it); return servers.says ?? v; } }; });
import { MarketBar, PhoneBar } from "@/components/lean/app/trade/MarketBar";
import { MarketFigures } from "@/components/lean/app/terminal/InfoSheet";
import { tokenDay } from "@/lib/engine/index/candles";
const bars = vi.hoisted(() => ({ rows: [] as unknown[], asked: [] as unknown[] }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: (m: unknown) => { bars.asked.push(m); return { candles: m ? bars.rows : [] }; } }));

const item = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, label: "BTC", asset: "BTC", markPrice: 50_000_000_000n, status: 0, riskCfg: Keypair.generate().publicKey, relayCfg: null, position: null, nowSlot: 1n,
  funding: { kind: "relay", rateE6: 800n } as never, limitsInput: { market: { oiLong: 2_000_000n, oiShort: 2_000_000n } } as never, limits: { maxLevX100: 1_000n, usersLong: 2_000_000n, usersShort: 1_000_000n } as never, ...o,
});
const text = (id: string) => screen.getByTestId(id).textContent;
afterEach(() => { cleanup(); servers.says = null; day.stats = null; day.volume = null; });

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
    expect(text("lean-oi")).toBe("L $100,000 / S $50,000"); expect(text("lean-funding")).toBe("longs pay 0.0100%");
    cleanup(); render(<MarketFigures it={item()} />);
    expect(text("lean-funding-8h")).toBe("longs pay 0.080%"); expect(text("lean-high")).toBe("$51,000.00"); expect(text("lean-low")).toBe("$49,000.00");
  });
  it("the price on chain says what it is for: liquidations are checked at it", () => {
    servers.says = { px: 50_100_000_000n, state: "live" }; render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />); const m = screen.getByTestId("lean-chain-mark"); expect(m.textContent).toContain("$50,000.00"); expect((m.closest("[title]") as HTMLElement).title).toBe("The price on chain: liquidations are checked at it, profit is shown at the live price. It follows the live price in steps");
  });
  it("not known is a dash; nothing traded is a real zero", () => {
    render(<MarketBar it={item({ limitsInput: null, limits: null, funding: { kind: "none", rule: "" } })} list={[]} nameOf={() => "X"} />);
    for (const id of ["lean-index", "lean-volume", "lean-oi"]) expect(text(id)).toBe("–");
    expect(text("lean-funding")).toBe("–");
    cleanup(); render(<MarketFigures it={item({ limitsInput: null, limits: null, funding: { kind: "none", rule: "" } })} />);
    for (const id of ["lean-funding-8h", "lean-high", "lean-low"]) expect(text(id)).toBe("–");
    cleanup();
    day.volume = 0; render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    expect(text("lean-volume")).toBe("$0");
  });
  it("official markets keep the plain name; one launched by a user on the same asset carries its address", () => {
    const [mine, other] = [item({ official: true }), item()];
    expect(marketName(mine, [mine, other])).toBe("BTC");
    expect(marketName(other, [mine, other])).toBe(`BTC · ${other.address.toBase58().slice(0, 4)}`);
  });
  it("on a phone pool and funding stand in the bar's second line, with nothing to scroll", () => {
    render(<PhoneBar it={item({ limitsInput: { lpEquity: 8_000_000_000n, market: { oiLong: 2_000_000n, oiShort: 2_000_000n } } as never })} list={[]} nameOf={() => "X"} />);
    const head = screen.getByTestId("lean-market-header"), pool = screen.getByTestId("lean-pool"), funding = screen.getByTestId("lean-funding");
    expect([pool.textContent, funding.textContent]).toEqual(["$8,000", "longs pay 0.0100%"]);
    expect(pool.parentElement).toBe(funding.parentElement); expect(head.contains(pool)).toBe(true);
    for (let e: HTMLElement | null = funding; e; e = e.parentElement) expect(e.className).not.toMatch(/overflow-(x-)?(auto|scroll)/);
    for (const id of ["lean-index", "lean-volume"]) expect(screen.queryByTestId(id)).toBeNull();
  });
  it("the header shows the 24 h high / low with what it is", () => {
    day.stats = { last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 49_000 };
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
    const range = screen.getByTestId("lean-day-range");
    expect(range.textContent).toBe("$51,000.00 / $49,000.00");
    expect(range.previousElementSibling?.textContent).toBe("24h high / low");
    expect((range.closest("[title]") as HTMLElement).title).toBe("The highest and lowest price of the last 24 h");
  });
  it("the header's 24 h high / low is a dash unless both are known; a zero is not a price", () => {
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
    expect(text("lean-day-range")).toBe("–");
    for (const st of [{ last: 50_010, change24h: 1.5, high24h: 51_000, low24h: undefined }, { last: 50_010, change24h: 1.5, high24h: undefined, low24h: 49_000 }, { last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 0 }]) {
      cleanup(); day.stats = st as never; render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
      expect(text("lean-day-range")).toBe("–");
    }
  });
  // the line wraps and hides what wraps: only a figure that stands last can be added without pushing Mark or Vault off it
  it("the header's line hides from its end: the price on chain and the funding stand first after the day's change, the 24 h high / low last", () => {
    servers.says = { px: 50_100_000_000n, state: "live" }; day.volume = 5;
    const labels = () => [...screen.getByRole("group", { name: "Market figures" }).children].slice(1).map((e) => e.firstElementChild?.firstElementChild?.textContent);
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
    expect(labels()).toEqual(["24h", "Mark", "Funding 1h", "Open interest", "Vault", "Index", "Volume here", "24h high / low"]);
    cleanup(); render(<MarketBar it={item({ mint: "Mint", unitExp: -9, asset: "1000X" } as never)} list={[]} nameOf={() => "X"} />);
    expect(labels()).toEqual(["24h", "Mark", "Funding 1h", "Open interest", "Vault", "DEX volume", "Volume here", "24h high / low"]);
    // measured on the live page over 45 layouts: 16 px between the figures and the short label let Vault show in 35 (was 32) and the DEX volume in 28 (was 21)
    expect(screen.getByRole("group", { name: "Market figures" }).className).toContain("gap-x-4"); expect(screen.getByTestId("lean-market-header").className).toContain(" gap-4 ");
    const cls = (id: string) => (screen.getByTestId(id).closest("[title]") as HTMLElement).className;
    expect(cls("lean-token-volume")).toBe("max-xl:hidden"); for (const id of ["lean-day-range", "lean-pool", "lean-chain-mark", "lean-funding", "lean-oi"]) expect(cls(id)).not.toMatch(/hidden/);
  });
  it("a token's header range is the high and low of its bars, per token", () => {
    const now = Date.now(), b = (h: number, close: number, high = close, low = close) => ({ timestamp: now - h * 3_600_000, open: close, high, low, close, volume: 1 });
    bars.rows = [b(25, 0.002), b(20, 0.004, 0.005, 0.0015), b(2, 0.003)];
    render(<MarketBar it={item({ mint: "Mint", unitExp: -9, asset: "1000X" } as never)} list={[]} nameOf={() => "X"} />);
    expect(text("lean-day-range")).toBe("$0.005 / $0.0015");
    const shown = text("lean-day-range"); cleanup(); render(<MarketFigures it={item({ mint: "Mint", unitExp: -9, asset: "1000X" } as never)} />);
    expect(`${text("lean-high")} / ${text("lean-low")}`).toBe(shown); // the same figures as behind Info
    bars.rows = [];
  });
});
