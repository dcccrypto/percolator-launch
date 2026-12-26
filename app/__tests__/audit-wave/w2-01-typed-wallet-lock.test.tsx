// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #1:
 * SeatTicket keys `box` ("order") and `cashBox` ("seat-first", emptyActs=true) by `it.address` ONLY,
 * NOT by wallet (`SeatTicket.tsx:51`).
 *  - (A) When Wallet A's first-trade deposit returns an unclear ("unknown") outcome, `cashBox` locks
 *    for UNCLEAR_MS (90s). Switching to Wallet B on the same market leaves Wallet B's deposit input
 *    readOnly, displays Wallet A's "Your last request may still go through" warning, and disables
 *    Wallet B's `seat-submit` button for 90s.
 *  - (B) When Wallet A has an order press in flight (`box.sending()`), switching to Wallet B on the
 *    same market leaves Wallet B's size input, side buttons, and `seat-submit` disabled even though
 *    `useSeat` split `busy`/`gates` per wallet (`press-02` fix).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

const state = vi.hoisted(() => ({
  wallet: null as PublicKey | null,
  tokenBalance: 500_000_000n as bigint | null,
}));

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ wallet: state.wallet, tokenBalance: state.tokenBalance, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: state.wallet }) })); // one wallet for the whole page, as in the app
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { __forgetTypedForTest, type Settle } from "@/hooks/lean/useTypedAmount";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const F = fixtureLimits, P = F.market.markPrice;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };

function mkItem(address: PublicKey) {
  return {
    address,
    asset: "BONK",
    label: "BONK",
    markPrice: P,
    funding: { kind: "none" },
    limits: { spreadBps: 100n, utilMaxBps: 200n, maxLevX100: 500n, roomBuy: 100_000n * U, roomSell: 100_000n * U, usersLong: 0n, usersShort: 0n },
    limitsInput: limits,
    margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n, minMm: 1000n, markPrice: P },
    bySeat: true,
    riskCfg: k(),
    halted: false,
    status: 0,
    trading: { stage: "ready" },
  } as any;
}

function mkDesk(opts: { noSeat: boolean; trade: SeatDesk["trade"] }): SeatDesk {
  return {
    view: opts.noSeat ? null : ({ address: k(), seat: { wallet: state.wallet!, asked: false, forced: false, seq: 1n, keys: [], portfolio: k() }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] }, slot: 100n } as any),
    readError: null,
    lane: { alive: 3, away: false, slot: 100n, prices: [P, P, P], capUsd: 50_000n * U, minUsd: 5n * U },
    mayTrade: !opts.noSeat,
    knows: true,
    myKey: opts.noSeat ? null : k(),
    busy: null,
    status: null,
    enter: async () => true,
    trade: opts.trade,
    close: async () => true,
    far: null,
    dropFar: () => {},
    byWallet: false,
    stuck: false,
    under: null,
    leave: async () => true,
    removeKey: async () => true,
    askClose: async () => true,
    settleClose: async () => true,
    dropClose: async () => true,
    clear: async () => true,
    end: async () => true,
  };
}

describe("aw2-01: SeatTicket useTypedAmount locks Wallet B after Wallet A's unclear deposit or inflight order", () => {
  beforeEach(() => { __forgetTypedForTest(); state.tokenBalance = 500n * U; });
  afterEach(() => { cleanup(); __forgetTypedForTest(); });

  it("control: switching from Wallet A to Wallet B when Wallet A's first deposit failed cleanly leaves Wallet B editable and enabled", async () => {
    const mkt = k(), wA = k(), wB = k(), it = mkItem(mkt);
    state.wallet = wA;
    const tradeA = vi.fn(async (_w: any, first?: { amount: bigint; done?: Settle }, done?: Settle) => {
      first?.done?.("failed");
      done?.("failed");
      return false;
    });
    const { rerender } = render(<SeatTicket it={it} d={mkDesk({ noSeat: true, trade: tradeA })} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    await act(async () => { fireEvent.click(screen.getByTestId("seat-submit")); });
    expect(tradeA).toHaveBeenCalledTimes(1);

    state.wallet = wB;
    const tradeB = vi.fn(async () => true);
    rerender(<SeatTicket it={it} d={mkDesk({ noSeat: true, trade: tradeB })} buys={true} setBuys={() => {}} />);
    expect((screen.getByTestId("seat-money") as HTMLInputElement).readOnly).toBe(false);
    expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("seat-wait")).toBeNull();
  });

  it("repro A: Wallet A first-trade deposit times out ('unknown') -> switching to Wallet B locks Wallet B's deposit input and submit button for 90s", async () => {
    const mkt = k(), wA = k(), wB = k(), it = mkItem(mkt);
    state.wallet = wA;
    const tradeA = vi.fn(async (_w: any, first?: { amount: bigint; done?: Settle }, done?: Settle) => {
      first?.done?.("unknown");
      done?.("unknown");
      return false;
    });
    const { rerender } = render(<SeatTicket it={it} d={mkDesk({ noSeat: true, trade: tradeA })} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    await act(async () => { fireEvent.click(screen.getByTestId("seat-submit")); });
    expect(tradeA).toHaveBeenCalledTimes(1);

    // Switch to Wallet B on the same market
    state.wallet = wB;
    const tradeB = vi.fn(async () => true);
    rerender(<SeatTicket it={it} d={mkDesk({ noSeat: true, trade: tradeB })} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });

    // Wallet B never sent any deposit — it must NOT be locked by Wallet A's 90s wait!
    expect((screen.getByTestId("seat-money") as HTMLInputElement).readOnly).toBe(false);
    expect(screen.queryByTestId("seat-wait")).toBeNull();
    expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("repro B: Wallet A has an order in flight -> switching to Wallet B on the same market freezes Wallet B's size input, side buttons, and submit", async () => {
    const mkt = k(), wA = k(), wB = k(), it = mkItem(mkt);
    state.wallet = wA;
    let finishA!: () => void;
    const tradeA = vi.fn((_w: any, _first?: any, done?: Settle) => new Promise<boolean>((res) => { finishA = () => { done?.("failed"); res(false); }; }));
    const { rerender } = render(<SeatTicket it={it} d={mkDesk({ noSeat: false, trade: tradeA })} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    act(() => { fireEvent.click(screen.getByTestId("seat-submit")); });
    expect(tradeA).toHaveBeenCalledTimes(1);

    // Switch to Wallet B on the same market (useSeat busy is null for Wallet B!)
    state.wallet = wB;
    const tradeB = vi.fn(async () => true);
    rerender(<SeatTicket it={it} d={mkDesk({ noSeat: false, trade: tradeB })} buys={true} setBuys={() => {}} />);

    expect((screen.getByTestId("seat-size-input") as HTMLInputElement).value).toBe(""); // an empty box of its own, not the amount of the other one
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    const lockedInput = (screen.getByTestId("seat-size-input") as HTMLInputElement).readOnly;
    const disabledSubmit = (screen.getByTestId("seat-submit") as HTMLButtonElement).disabled;
    const disabledSide = (screen.getByTestId("seat-side-short") as HTMLButtonElement).disabled;
    act(() => finishA());

    expect(lockedInput).toBe(false);
    expect(disabledSide).toBe(false);
    expect(disabledSubmit).toBe(false);
  });
});
