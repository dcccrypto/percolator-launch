// @vitest-environment happy-dom
/**
 * Persona 1 (first-time user without test money) & Persona 2 (impatient trader on bad wifi) on SeatTicket.
 * Tests:
 * 1) Visiting any ended/paused seat market without typing sets `touched: true` via `box.convert("", true)`
 *    and hijacks `/trade` via `useTypedOwner("order")`.
 * 2) First-time user with 0 USDC types a size and gets silently disabled `"Deposit  and buy $50.00"` with zero warning.
 * 3) First-trade deposit confirmation timeout (`"unknown"`) clears `cashBox` with `waiting=false` and NO `BoxNote` lock,
 *    letting the impatient user immediately re-type and double-deposit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, renderHook, act } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const acc = vi.hoisted(() => ({
  wallet: null as unknown,
  tokenBalance: 0n as bigint | null,
}));

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { __forgetTypedForTest, useTypedOwner, type Settle } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, F = fixtureLimits, P = F.market.markPrice;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };

const mkItem = (address = Keypair.generate().publicKey, o: object = {}) =>
  ({
    address, label: "BONK", asset: "BONK", markPrice: P,
    limitsInput: limits,
    limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n },
    margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
    position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
    ...o,
  }) as unknown as MarketItem;

const mkDesk = (o: object = {}) =>
  ({
    view: null, readError: null,
    lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U },
    mayTrade: false, knows: true, myKey: null, busy: null, status: null,
    trade: async () => true, close: async () => true,
    ...o,
  }) as unknown as SeatDesk;

beforeEach(() => {
  __forgetTypedForTest();
  acc.wallet = Keypair.generate().publicKey;
  acc.tokenBalance = 0n;
});
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("P1 & P2: SeatTicket real-user failures", () => {
  it("REPRO (Idea #14): merely viewing an ended seat market without typing must NOT mark it as useTypedOwner('order')", () => {
    const deadAddr = Keypair.generate().publicKey;
    // status=2 (RESOLVED) -> ended market
    render(<SeatTicket it={mkItem(deadAddr, { status: 2 })} d={mkDesk()} buys={true} setBuys={() => {}} />);
    const { result } = renderHook(() => useTypedOwner("seat-first", "order"));
    // User never typed anything; /trade should NOT be pinned to this ended market
    expect(result.current).toBeNull();
  });

  it("CONTROL (Idea #14): when the user actually types an amount on a market, the page stays on that market", () => {
    const liveAddr = Keypair.generate().publicKey;
    render(<SeatTicket it={mkItem(liveAddr)} d={mkDesk()} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } });
    const { result } = renderHook(() => useTypedOwner("seat-first", "order")); // as in trade/page.ts
    expect(result.current).toBe(liveAddr.toBase58());
  });

  it("REPRO (Idea #12): first-time user with 0 USDC types $50 — button must not have broken double-space or silent disable without explanation", () => {
    acc.tokenBalance = 0n;
    render(<SeatTicket it={mkItem()} d={mkDesk()} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "50" } });
    const btn = screen.getByTestId("seat-submit") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    // Expected: either a clear warning explains why they can't submit (need USDC), and button text isn't malformed "Deposit  and buy"
    expect(btn.textContent).not.toMatch(/Deposit|\s{2,}/);
    expect(screen.queryByTestId("seat-stop") ?? screen.queryByTestId("seat-money-short")).not.toBeNull();
  });

  it("CONTROL (Idea #12): first-time user WITH $500 USDC typing $100 sees a valid enabled button and exactly that amount leaving the wallet", () => {
    acc.tokenBalance = 500n * U;
    render(<SeatTicket it={mkItem()} d={mkDesk()} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } });
    const btn = screen.getByTestId("seat-submit") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toMatch(/^Long BONK · \$99\.\d\d$/); // $100 at 1x, the fee and the spread inside it
    expect(screen.getByTestId("seat-pays").textContent).toContain("$100.00");
  });

  it("REPRO (Idea #9): first-trade deposit confirmation timeout ('unknown') must lock seat-money with BoxNote warning to prevent double-deposit", async () => {
    acc.tokenBalance = 500n * U;
    let cashSettle: Settle | undefined;
    let orderSettle: Settle | undefined;
    const trade = vi.fn(async (_w: unknown, first?: { amount: bigint; done?: Settle }, done?: Settle) => {
      cashSettle = first?.done;
      orderSettle = done;
      // Simulate bad wifi: deposit tx confirmation timed out -> outcomeOf(e) === "unknown"
      cashSettle?.("unknown");
      orderSettle?.("unknown");
      return false;
    });
    render(<SeatTicket it={mkItem()} d={mkDesk({ trade })} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "50" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("seat-submit"));
    });
    expect(trade).toHaveBeenCalledTimes(1);
    // Expected: BoxNote warns that the deposit may still go through AND seat-money stays locked (readOnly)
    expect(screen.queryByTestId("seat-wait")).not.toBeNull();
    expect((screen.getByTestId("seat-money") as HTMLInputElement).readOnly).toBe(true);
  });

  it("CONTROL (Idea #9): SeatMoney (emptyActs=true) DOES lock and show BoxNote on 'unknown' outcome", async () => {
    const { SeatMoney } = await import("@/components/lean/addons/SeatTicket");
    acc.tokenBalance = 500n * U;
    const enter = vi.fn(async (_a: bigint, _al: boolean, done?: Settle) => { done?.("unknown"); return false; });
    const v = { address: Keypair.generate().publicKey, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: Keypair.generate().publicKey }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [{ side: "long", size: U, notional: 100n * U }] } };
    render(<SeatMoney d={mkDesk({ view: v, enter })} it={mkItem()} />);
    fireEvent.change(screen.getByTestId("seat-amount"), { target: { value: "50" } });
    await act(async () => { fireEvent.click(screen.getByTestId("seat-deposit")); });
    expect(screen.queryByTestId("seat-money-wait")).not.toBeNull();
    expect((screen.getByTestId("seat-amount") as HTMLInputElement).readOnly).toBe(true);
  });
});
