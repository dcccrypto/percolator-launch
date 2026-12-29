// @vitest-environment happy-dom
/** the open positions (terminal/Positions): the one on screen closes in the page's own sheet, any other, and all of them on a page without a market, in a sheet over the page */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { useState } from "react";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => ({ view: h.view, readError: null, busy: null, status: null, mayTrade: true }) }));
vi.mock("@/components/lean/addons/SeatTicket", () => ({ SeatMoney: () => null, SeatClose: () => { const [of] = useState(() => ++h.boxes); return <p data-testid="box">{of}</p>; } }));
const h = vi.hoisted(() => ({ view: undefined as unknown, boxes: 0 }));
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
  it("one read that finds no account does not take the close box away, with the part that is chosen in it", () => {
    h.view = { account: { positions: [{}] } }; const r = render(<Positions p={p()} />); fireEvent.click(screen.getByTestId("lean-position-manage")); const was = screen.getByTestId("box").textContent;
    for (const v of [null, { account: { positions: [{}] } }, undefined, { account: { positions: [{}] } }]) { h.view = v; r.rerender(<Positions p={p()} />); expect(screen.getByTestId("box").textContent).toBe(was); }
    h.view = undefined;
  });
});

describe("what a row says", () => {
  it("the price now with the digits of the price over the chart", () => {
    render(<Positions p={p()} />); expect(screen.getByTestId("lean-position-mark").textContent).toBe("$0.068123");
  });
  it("a position in danger says so under its liquidation price too, for where the health column has no room; a healthy one does not", () => {
    const health = (status: string) => ({ status, side: "long", liqPrice: 60_000n, liquidatable: false, equity: 3_000_000n, mm: 2_800_000n, maintenance: 2_800_000n }) as never;
    render(<Positions p={p(row({ health: health("near") }))} />); expect(within(screen.getByTestId("lean-position-liq")).getByText(/liquidation/i).closest(".xl\\:hidden")).toBeTruthy(); cleanup();
    render(<Positions p={p(row({ health: health("ok") }))} />); expect(screen.getByTestId("lean-position-liq").querySelector(".xl\\:hidden")).toBeNull();
  });
});
