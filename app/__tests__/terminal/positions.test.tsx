// @vitest-environment happy-dom
/** the open positions (terminal/Positions): the one on screen closes in the page's own sheet, any other, and all of them on a page without a market, in a sheet over the page */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => ({ view: undefined, readError: null, busy: null, status: null, mayTrade: true }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: {} } }), useLeanAccount: () => ({ wallet: PublicKey.default, refresh: async () => {} }), useLeanMarkets: () => ({ items: [] }), useLeanAppFaucet: () => ({ enabled: false }) }));

import { Positions, type OpenPositions } from "@/components/lean/app/terminal/Positions";

afterEach(cleanup);
const at = Keypair.generate().publicKey, key = at.toBase58();
const row = (o: object = {}) => ({ key, name: "RAY", side: "long", size: 5_000_000n, notional: 50_000_000n, pnl: 0n, mm: 1n, core: null, health: null, entry: 10_000_000n, parts: null, since: null, live: { state: "live", px: 68_123n, at: 0 },
  item: { address: at, label: "RAY", asset: "RAY", markPrice: 68_000n, bySeat: true, seat: { seat: { asked: false } } }, ...o });
const p = (r = row()) => ({ rows: [r], markets: { items: [], busy: null, refresh: async () => {} }, account: { wallet: PublicKey.default, account: null, actions: { busy: null } } }) as unknown as OpenPositions;
const desk = { busy: null, view: { seat: { asked: false } } } as unknown as SeatDesk;

describe("close in the row", () => {
  it("the market on screen: the page's own sheet", () => {
    const onClose = vi.fn(); render(<Positions p={p()} market={key} d={desk} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("lean-position-close")); expect(onClose).toHaveBeenCalledTimes(1); expect(screen.queryByTestId("close-there")).toBeNull();
  });
  it("a page without a market: every row opens a sheet of its own", () => {
    render(<Positions p={p()} />); expect(screen.queryByTestId("lean-position-close")).toBeNull();
    fireEvent.click(screen.getByTestId("lean-position-manage")); expect(screen.getByTestId("close-there")).toBeTruthy();
  });
});

describe("what a row says", () => {
  it("the price now as every price is written: four digits that count, no $", () => {
    render(<Positions p={p()} />); expect(screen.getByTestId("lean-position-mark").textContent).toBe("0.06812");
  });
  it("a position in danger says so at its name; a healthy one says nothing, and there is no column for it", () => {
    const health = (status: string) => ({ status, side: "long", liqPrice: 60_000n, liquidatable: false, equity: 3_000_000n, mm: 2_800_000n, maintenance: 2_800_000n }) as never;
    render(<Positions p={p(row({ health: health("near") }))} />); expect(within(screen.getByTestId("lean-position-row")).getByText("Close to liquidation")).toBeTruthy(); expect(screen.queryByTestId("lean-position-health")).toBeNull(); cleanup();
    render(<Positions p={p(row({ health: health("ok") }))} />); expect(within(screen.getByTestId("lean-position-row")).queryByText(/liquidation|healthy/i)).toBeNull();
  });
  it("a price that is not live is said at the name; a live one says nothing", () => {
    render(<Positions p={p(row({ live: { state: "stopped", px: 68_123n, at: 0 } }))} />); expect(screen.getByTestId("lean-position-stopped").textContent).toBe("Price not live"); cleanup();
    render(<Positions p={p()} />); expect(screen.queryByTestId("lean-position-stopped")).toBeNull();
  });
});
