// @vitest-environment happy-dom
/**
 * What the page must never do: (takes more than agreed / text promises what the program does not do).
 * Each test asserts the EXPECTED truthful/safe behavior.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const U = 1_000_000n;
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 12_349_999n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const P = fixtureLimits.market.markPrice;

beforeEach(() => {
  acc.wallet = Keypair.generate().publicKey;
  acc.tokenBalance = 12_349_999n; // $12.349999 in wallet
});
afterEach(() => {
  cleanup();
  __forgetTypedForTest();
});

describe("takes more than shown / false program promises", () => {
  it("first-trade deposit must NOT take more USDC than the amount shown in the input box", () => {
    const sent: { amount?: bigint }[] = [];
    const it0 = {
      address: Keypair.generate().publicKey, label: "NEET", asset: "NEET", markPrice: P,
      limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U },
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: Keypair.generate().publicKey,
      position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
    } as unknown as MarketItem;
    const d = {
      view: null, readError: null,
      lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U },
      mayTrade: false, knows: true, myKey: null, busy: null, status: null,
      trade: async (_w: unknown, first?: { amount: bigint }) => { sent.push({ amount: first?.amount }); return true; },
      enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true,
      removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true,
      far: null, dropFar: () => {}, byWallet: false, under: null,
    } as unknown as SeatDesk;

    render(<SeatTicket it={it0} d={d} buys={true} setBuys={() => {}} />);
    fireEvent.click(screen.getByTestId("seat-money-pct-100")); // all of it
    const shownInput = (screen.getByTestId("seat-money") as HTMLInputElement).value;
    expect(shownInput).toBe("12.34");

    expect(screen.getByTestId("seat-pays").textContent).toContain("$12.34");
    fireEvent.click(screen.getByTestId("seat-submit"));

    // Expected: signed deposit amount <= 12.34 USDC (12_340_000n) as shown in the input box — NOT 12_349_999n!
    expect(sent).toHaveLength(1);
    expect(sent[0]!.amount).toBe(12_340_000n);

    // and typed past the cent: still whole cents, never rounded up
    cleanup(); __forgetTypedForTest(); render(<SeatTicket it={it0} d={d} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "12.349999" } });
    fireEvent.click(screen.getByTestId("seat-submit"));
    expect(sent[1]!.amount).toBe(12_340_000n);
  });
});
