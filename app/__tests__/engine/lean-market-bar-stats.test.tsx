/** the market bar and the list rows show real figures, and "–" only for what is not known */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { marketName, type MarketItem } from "@/lib/engine/addons/views/read";

const day = vi.hoisted(() => ({ stats: null as null | { last: number; change24h: number; high24h: number; low24h: number }, volume: null as number | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => null }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ forMarket: () => day.stats, volumeOf: () => day.volume }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({}), useLeanAppFaucet: () => ({}), useLeanMarkets: () => ({}) }));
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
    expect(text("lean-token-volume")).toBe("$1,500"); expect(screen.queryByTestId("lean-volume")).toBeNull(); expect(screen.queryByTestId("lean-index")).toBeNull();
    cleanup(); render(<MarketFigures it={item({ mint: "Mint", unitExp: -9, asset: "1000X", tokenPrice: { price: 3_100_000n, ageSlots: 1n, capUsd: 1n } } as never)} />); expect(text("lean-index")).toBe("0.003100");
    cleanup(); bars.asked = []; render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />); expect(bars.asked).toEqual([null]);
  });
});

describe("market figures", () => {
  it("a token's 24 h change beside the price is the figure its list row shows, also when its bars count the day differently", () => {
    const now = Date.now(), b = (h: number, close: number) => ({ timestamp: now - h * 3_600_000, open: close, high: close, low: close, close, volume: 1 }); bars.rows = [b(25, 0.002), b(2, 0.003)]; // +50 % by the bars
    day.stats = { change24h: -2 } as never;
    const it_ = item({ mint: "Mint", unitExp: -9, asset: "1000X", markPrice: 3_000_000n, tokenPrice: { price: 3_100_000n, ageSlots: 1n, capUsd: 1n } } as never);
    for (const Bar of [MarketBar, PhoneBar]) { render(<Bar it={it_} list={[]} nameOf={() => "X"} />); expect(text("lean-change")).toBe("−2.00% 24h"); expect(text("lean-mark")).toBe("0.003000"); expect(text("lean-market-header")).not.toContain("50.00%"); cleanup(); }
    bars.rows = [];
  });
  it("index, volume, both sides of the open interest, funding per hour in the bar and behind Info", () => {
    day.stats = { last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 49_000 }; day.volume = 1234.4;
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
    expect(text("lean-volume")).toBe("$1,234");
    expect(text("lean-oi")).toBe("L $100,000 / S $50,000"); expect(text("lean-funding")).toBe("longs pay 0.0100%");
    cleanup(); render(<MarketFigures it={item()} />);
    expect(text("lean-index")).toBe("50,010.00"); expect(text("lean-funding-1h")).toBe("longs pay 0.0100%"); expect(text("lean-high")).toBe("51,000.00"); expect(text("lean-low")).toBe("49,000.00");
  });
  it("not known is a dash; nothing traded is a real zero", () => {
    render(<MarketBar it={item({ limitsInput: null, limits: null, funding: { kind: "none", rule: "" } })} list={[]} nameOf={() => "X"} />);
    for (const id of ["lean-volume", "lean-oi"]) expect(text(id)).toBe("–");
    expect(text("lean-funding")).toBe("–");
    cleanup(); render(<MarketFigures it={item({ limitsInput: null, limits: null, funding: { kind: "none", rule: "" } })} />);
    for (const id of ["lean-index", "lean-funding-1h", "lean-high", "lean-low"]) expect(text(id)).toBe("–");
    cleanup();
    day.volume = 0; render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    expect(text("lean-volume")).toBe("$0");
  });
  it("official markets keep the plain name; one launched by a user on the same asset carries its address", () => {
    const [mine, other] = [item({ official: true }), item()];
    expect(marketName(mine, [mine, other])).toBe("BTC");
    expect(marketName(other, [mine, other])).toBe(`BTC · ${other.address.toBase58().slice(0, 4)}`);
  });
  // 28 Dec: the price moved from the wide ruler to the bar; vault and funding are one press behind it (InfoSheet) and in the order box
  it("on a phone the bar has the price, with nothing to scroll; vault and funding stand behind a press on it", () => {
    const it_ = item({ limitsInput: { lpEquity: 8_000_000_000n, market: { oiLong: 2_000_000n, oiShort: 2_000_000n } } as never }), info = vi.fn();
    render(<PhoneBar it={it_} list={[]} nameOf={() => "X"} onInfo={info} />); const mark = screen.getByTestId("lean-mark");
    expect(screen.getByTestId("phone-figures").contains(mark)).toBe(true); fireEvent.click(mark); expect(info).toHaveBeenCalled();
    for (let e: HTMLElement | null = mark; e; e = e.parentElement) expect(e.className).not.toMatch(/overflow-(x-)?(auto|scroll)/);
    for (const id of ["lean-index", "lean-volume"]) expect(screen.queryByTestId(id)).toBeNull();
    cleanup(); render(<MarketFigures it={it_} />); expect(document.body.textContent).toContain("$8,000"); expect(document.body.textContent).toContain("longs pay 0.0100%");
  });
});
