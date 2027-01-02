// @vitest-environment happy-dom
/** The table of markets (/markets, the start page): sorted by the price a person sees, the day and the volume in the row, one word for a market that only closes, the mark of the deployment's own markets. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const day = vi.hoisted(() => ({ change: 1.5 as number | null, volume: 1234 as number | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ pending: false, forMarket: () => (day.change === null ? null : { change24h: day.change }), volumeOf: () => day.volume, sparkOf: () => null }) }));
vi.mock("@/hooks/lean/useMarketIntent", () => ({ useMarketIntent: () => () => ({}) }));
import { MarketTable } from "@/components/lean/app/markets/MarketTable";

const item = (label: string, markPrice: bigint, o: object = {}) => ({ address: Keypair.generate().publicKey, label, asset: label, markPrice, status: 0, limits: null, limitsInput: null, margins: null, position: null, riskCfg: Keypair.generate().publicKey, funding: { kind: "none" }, ...o }) as unknown as MarketItem;
const table = (items: MarketItem[], o: object = {}) => render(<MarketTable label="Markets" lines={items.map((it) => ({ it, name: it.label }))} {...o} />);
const rows = () => screen.getAllByTestId("lean-market-row"), names = () => rows().map((r) => /SOL|WIF|BONK/.exec(r.textContent!)![0]);
afterEach(() => { cleanup(); day.change = 1.5; day.volume = 1234; });

describe("the table of markets", () => {
  it("sorts by the price of one token, as it is shown, not by the contract's (aw3-08)", () => {
    const bonk = item("BONK", 20_000n, { unitExp: -9 }), wif = item("WIF", 10_000n, { unitExp: 0 }), sol = item("SOL", 150_000_000n, { unitExp: 0 });
    expect(tokensPer(bonk)).toBe(1000n); expect(tokenPxText(bonk.markPrice, tokensPer(bonk))).toMatch(/^\$0\.0₄/); // its contract's figure is above WIF's
    table([bonk, wif, sol], { sort: { id: "price", down: true } }); expect(names()).toEqual(["SOL", "WIF", "BONK"]);
    cleanup(); table([sol, bonk, wif], { sort: { id: "price", down: false } }); expect(names()).toEqual(["BONK", "WIF", "SOL"]);
  });
  it("carries the day and the volume; not known is a dash", () => {
    table([item("BTC", 1_000_000n)]); expect(screen.getByTestId("lean-row-day").textContent).toBe("+1.50%"); expect(screen.getByTestId("lean-row-volume").textContent).toMatch(/^\$1\.2\d?K$|^\$1,234$/);
    cleanup(); day.change = null; day.volume = null; table([item("BTC", 1_000_000n)]); expect(screen.getByTestId("lean-row-day").textContent).toBe("–"); expect(screen.getByTestId("lean-row-volume").textContent).toBe("–");
  });
  it("the short list says a state only where a market is not plainly open", () => {
    table([item("BTC", 1_000_000n)], { brief: true }); expect(screen.queryByTestId("market-status")).toBeNull();
    cleanup(); table([item("BTC", 1_000_000n, { halted: true })], { brief: true }); expect(within(rows()[0]!).getByTestId("market-status").textContent).toMatch(/Closes only|Paused/);
  });
  // F38 (David, 26 Dec: "a lot of info missing on the live markets list on the landing page")
  it("the start page's list carries open interest, funding and the vault beside price, 24 h, volume and leverage", () => {
    table([item("BTC", 1_000_000n)], { brief: true });
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent!.replace("↓", ""))).toEqual(["Market", "Price", "24h", "Last 24h", "Volume 24h", "Open interest", "Funding 1h", "Vault", "Leverage"]);
    expect(rows()[0]!.querySelector('[data-label="Funding 1h"]')!.className).not.toContain("max-md:hidden");
  });
  // 390 px: "$0 vol · can mint …" — the words a buyer most needs were the ones cut off
  it("on a phone the warning words stand on their own line and are not cut", () => {
    table([item("BTC", 1_000_000n, { flags: ["mintable", "new"] })]);
    const words = screen.getByTestId("lean-row-warns");
    expect(words.textContent).toBe("can mint more, new"); expect(words.className).toContain("max-md:block");
    const facts = screen.getByTestId("lean-row-facts").className.split(" ");
    expect(facts).not.toContain("truncate"); expect(facts).toContain("md:truncate");
  });
  it("marks the deployment's own markets", () => {
    table([item("BTC", 1_000_000n, { official: true }), item("ETH", 1_000_000n)]);
    expect(rows().map((r) => within(r).queryByTestId("market-official") !== null)).toEqual([true, false]);
  });
});
