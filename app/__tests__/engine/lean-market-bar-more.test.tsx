/** the header's figures that do not fit in the row are counted on a button, and one press shows them */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => null }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: () => 1, useIndexStats: () => ({ forMarket: () => ({ last: 50_010, change24h: 1.5, high24h: 51_000, low24h: 49_000 }), volumeOf: () => 1234 }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({}), useLeanAppFaucet: () => ({}), useLeanMarkets: () => ({}) }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
import { MarketBar } from "@/components/lean/app/trade/MarketBar";

const item = (): MarketItem => ({
  address: Keypair.generate().publicKey, label: "BTC", asset: "BTC", markPrice: 50_000_000_000n, status: 0, riskCfg: Keypair.generate().publicKey, relayCfg: null, position: null, nowSlot: 1n,
  funding: { kind: "relay", rateE6: 800n } as never, limitsInput: { lpEquity: 8_000_000_000n, market: { oiLong: 2_000_000n, oiShort: 2_000_000n } } as never, limits: { maxLevX100: 1_000n, usersLong: 2_000_000n, usersShort: 1_000_000n } as never,
});

/** the line as a browser lays it out: the first `room` figures stand in the row, the rest wrap below it; `gone` are not shown at this width */
const lay = { room: 99, gone: [] as string[] };
const inLine = (e: HTMLElement) => e.parentElement?.getAttribute("aria-label") === "Market figures";
const nth = (e: HTMLElement) => Array.from(e.parentElement!.children).indexOf(e);
const was = { top: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop"), height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight") };
beforeEach(() => {
  lay.room = 99; lay.gone = [];
  Object.defineProperty(HTMLElement.prototype, "offsetTop", { configurable: true, get(this: HTMLElement) { return !inLine(this) ? 0 : nth(this) > lay.room ? 56 : nth(this) ? 9 : 8; } });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return !inLine(this) || lay.gone.includes(this.firstElementChild?.firstElementChild?.textContent ?? "") ? 0 : nth(this) ? 34 : 36; } });
});
afterEach(() => {
  cleanup();
  for (const [k, d] of [["offsetTop", was.top], ["offsetHeight", was.height]] as const) if (d) Object.defineProperty(HTMLElement.prototype, k, d); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
});
const bar = () => render(<MarketBar it={item()} list={[]} nameOf={() => "BTC"} />);
const pairs = (at: Element) => Array.from(at.querySelectorAll<HTMLElement>(".fig")).map((v) => [v.previousElementSibling?.textContent, v.textContent]);

describe("the header's figures that do not fit in its row", () => {
  it("are counted on a button, and one press shows each with its label and value, in the row's order", () => {
    lay.room = 3; bar();
    const press = screen.getByRole("button", { name: "4 more figures" }); expect(press.textContent).toBe("+4");
    expect(screen.queryByTestId("lean-figures-more")).toBeNull();
    fireEvent.click(press);
    expect(pairs(screen.getByTestId("lean-figures-more"))).toEqual([["Vault", "$8,000"], ["Index", "$50,010.00"], ["Volume here", "$1,234"], ["24h high / low", "$51,000.00 / $49,000.00"]]);
    // each figure keeps its one name on the page
    for (const id of ["lean-pool", "lean-index", "lean-volume", "lean-day-range"]) expect(screen.getAllByTestId(id)).toHaveLength(1);
  });
  it("one that is not shown at this width is among them", () => {
    lay.gone = ["Funding 1h"]; bar();
    fireEvent.click(screen.getByRole("button", { name: "1 more figure" }));
    expect(pairs(screen.getByTestId("lean-figures-more"))).toEqual([["Funding 1h", "longs pay 0.0100%"]]);
  });
  it("there is no button when all of them stand in the row", () => {
    bar(); expect(screen.queryByRole("button", { name: /more figure/ })).toBeNull();
    expect(within(screen.getByRole("group", { name: "Market figures" })).getByTestId("lean-day-range")).toBeTruthy();
  });
});
