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

const item = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, label: "BTC", asset: "BTC", markPrice: 50_000_000_000n, status: 0, riskCfg: Keypair.generate().publicKey, relayCfg: null, limits: null, position: null, nowSlot: 1n,
  funding: { kind: "relay", rateE6: 800n } as never, limitsInput: { market: { oiLong: 2_000_000n, oiShort: 1_000_000n } } as never, ...o,
});
const text = (id: string) => screen.getByTestId(id).textContent;
afterEach(() => { cleanup(); day.stats = null; day.volume = null; });

describe("market figures", () => {
  it("index, volume, both sides of the open interest, funding per hour and per 8 hours", () => {
    day.stats = { last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 49_000 }; day.volume = 1234.4;
    render(<MarketBar it={item()} list={[]} nameOf={() => "BTC-PERP"} />);
    expect(text("lean-index")).toBe("$50,010.00"); expect(text("lean-volume")).toBe("$1,234");
    expect(text("lean-oi")).toBe("$100,000 / $50,000"); expect(text("lean-funding")).toBe("+0.0100% / +0.080%");
  });
  it("not known is a dash; nothing traded is a real zero", () => {
    const { rerender } = render(<MarketBar it={item({ limitsInput: null, funding: { kind: "none", rule: "" } })} list={[]} nameOf={() => "X"} />);
    for (const id of ["lean-index", "lean-volume", "lean-oi"]) expect(text(id)).toBe("–");
    expect(text("lean-funding")).toBe("– / –");
    day.volume = 0; rerender(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    expect(text("lean-volume")).toBe("$0");
  });
  it("a list row carries the volume and the 24 h change", () => {
    day.stats = { last: 1, change24h: -2, high24h: 1, low24h: 1 }; day.volume = 70.7;
    render(<MarketRow it={item()} name="BTC-PERP" />);
    expect(text("lean-row-volume")).toBe("$71"); expect(text("lean-row-day")).toBe("-2.00%$71"); // the phone's cell
    expect(screen.getAllByText("-2.00%").map((e) => !!e.closest('[data-testid="lean-row-day"]'))).toEqual([false, true]); // the 24 h column, then the phone's cell
  });
  it("official markets are marked and keep the plain name; one launched by a user on the same asset carries its address", () => {
    const [mine, other] = [item({ official: true }), item()];
    expect(marketName(mine, [mine, other])).toBe("BTC-PERP");
    expect(marketName(other, [mine, other])).toBe(`BTC-PERP · ${other.address.toBase58().slice(0, 4)}`);
    render(<><MarketRow it={mine} name="BTC-PERP" /><MarketRow it={other} name="BTC-PERP · x" /></>);
    expect(screen.getAllByTestId("lean-market-row").map((r) => within(r).queryByTestId("market-official") !== null)).toEqual([true, false]);
  });
  it("on a phone funding and open interest come first in the strip, before it has to be scrolled", () => {
    render(<MarketBar it={item()} list={[]} nameOf={() => "X"} />);
    const first = (id: string) => screen.getByTestId(id).parentElement!.className.includes("order-first");
    expect([first("lean-funding"), first("lean-oi"), first("lean-index"), first("lean-volume")]).toEqual([true, true, false, false]);
  });
});
