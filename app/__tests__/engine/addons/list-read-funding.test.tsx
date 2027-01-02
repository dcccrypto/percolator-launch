// @vitest-environment happy-dom
/** A read of the whole list carries the market apart from the seat: the funding part of a position must not drop out with it. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const st = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, error: null, addons: {} }), useLeanAppFaucet: () => ({ enabled: false }), useLeanMarkets: () => ({ items: st.items, busy: null, status: null, actionError: null, closePosition: vi.fn() }), useLeanAccount: () => ({ wallet: st.items.length ? Keypair.generate().publicKey : null, account: { equity: 0n, capital: 0n, positions: [] }, actions: { busy: null }, quoteDecimals: 6 }) }));
import { PositionsTable } from "../helpers/positions";
import { put, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const U = 1_000_000n, P = 100n * U, addr = Keypair.generate().publicKey, seatAt = Keypair.generate().publicKey, K = 1n << 62n;
afterEach(() => { cleanup(); __forgetEntriesForTest(); });

describe("funding on a list read", () => {
  it("is read from the market the list carries", () => {
    const market = { markPrice: P, kLong: K - 2n * U * 10_000n, kShort: K, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U };
    put(seatAt.toBase58(), { seq: 3n, held: U, cost: U * P, mark: U * P, k: U * K });
    st.items = [{ address: addr, label: "NEET", asset: "NEET", markPrice: P, bySeat: true, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, coreState: market, position: { side: "long", notional: P }, funding: { kind: "none" }, status: 0,
      seat: { address: seatAt, seat: { seq: 3n }, account: { equity: 50n * U, positions: [{ side: "long", size: U, notional: P, pnl: 0n, marketId: "1", health: null }] } } }];
    render(<PositionsTable />);
    fireEvent.click(screen.getByTestId("lean-pnl-parts"));
    expect(screen.getByTestId("pnl-funding").textContent).toBe("-$2.00"); expect(screen.getByTestId("pnl-net").parentElement!.textContent).toContain("Net");
    expect(screen.getByTestId("lean-position-lever").textContent).toMatch(/2(\.0)?×/); // $100 of position on $50
  });
});
