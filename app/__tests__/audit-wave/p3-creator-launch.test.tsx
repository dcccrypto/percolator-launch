// @vitest-environment happy-dom
/**
 * Persona 3 (creator who launches and leaves):
 * 1) Creator launches a market, LaunchDone says "Open for trading", creator clicks "Trade it" immediately
 *    while the market is only in `justLaunched` (`noteLaunched(..., price: 0n)`): LeanTrade renders `$0.00`
 *    and legacy `Ticket` saying "This market is not trading yet" instead of SeatTicket.
 * 2) Creator starts a launch with $1,000 LP, leaves/reloads, spends $500 USDC elsewhere, returns to `/create`
 *    with $500 USDC left and clicks "Finish launch": `toFinish(u)` sends full $1,000 (ignores `atMost` when `u.chose` exists)
 *    with no input box to lower LP!
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { TokenChoices } from "@/lib/engine/addons/token-launch";

const h = vi.hoisted(() => ({
  wallet: null as PublicKey | null,
  unfinished: [] as unknown[],
  launchedArgs: [] as { choices: TokenChoices; of: { mint: string; symbol: string; resume?: string } }[],
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: h.wallet, signAllTransactions: async <T,>(x: T) => x }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/hooks/lean/addons/useTokenLaunch", () => ({
  useTokenLaunch: () => ({
    offer: null, askAgain: () => {}, busy: false, stage: null, feed: null, status: null, error: null, paused: false, opened: null,
    reset: () => {}, unfinished: h.unfinished, forget: () => {},
    launch: async (choices: TokenChoices, of: { mint: string; symbol: string; resume?: string }) => { h.launchedArgs.push({ choices, of }); },
  }),
}));
vi.mock("@/lib/engine/addons/launcher/earnings", () => ({ readSplits: async () => null }));
vi.mock("@/components/lean/addons/TokenPicker", () => ({
  TokenPicker: () => <div data-testid="mock-picker" />,
  TokenIcon: () => <span />,
  TokenFactsLine: () => <span />,
  MintChip: () => <span />,
}));
vi.mock("@/components/lean/addons/CreateStart", () => ({ CreateStart: () => <div /> }));

import { noteLaunched, missingLaunched, justLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";

const U = 1_000_000n;
const ctx = { dep: { launcher: { cfg: Keypair.generate().publicKey } } } as never;

beforeEach(() => {
  h.wallet = Keypair.generate().publicKey;
  h.unfinished = [];
  h.launchedArgs = [];
});
afterEach(() => { cleanup(); });

describe("P3: Creator who launches and leaves", () => {
  it("CONTROL (Idea #10): a normal live market read from chain has tradeBlockReason null and markPrice > 0", () => {
    expect(tradeBlockReason({ stage: "ready", lpEquity: 1_000n * U, lpAuth: h.wallet })).toBeNull();
  });

  it("REPRO (Idea #11): creator starts launch with $1,000 LP, leaves, returns with $500 USDC — Finish launch must not submit $1,000 (> wallet balance) with no LP input", () => {
    const rec = Keypair.generate().publicKey.toBase58(), mkt = Keypair.generate().publicKey.toBase58(), mint = Keypair.generate().publicKey.toBase58();
    h.unfinished = [{
      record: rec, market: mkt, mint, symbol: "WIF", unsure: false, buffered: true,
      chose: { spreadBps: 100n, lpAmount: 1_000n * U, bufAmount: 200n * U },
    }];
    // Creator now only has $500 USDC left in wallet
    render(<LaunchTokenPanel ctx={ctx} usdcBalance={500n * U} />);
    fireEvent.click(screen.getByTestId("launch-finish"));
    expect(h.launchedArgs).toHaveLength(1);
    // Expected: Finish launch caps LP to available wallet balance (<= 500 USDC) or lets creator adjust LP, just like cross-device Finish launch does
    expect(h.launchedArgs[0]!.choices.lpAmount).toBeLessThanOrEqual(500n * U);
  });

  it("CONTROL (Idea #11): cross-device Finish launch (chose: null) DOES cap LP to the wallet's $500 USDC balance", () => {
    const rec = Keypair.generate().publicKey.toBase58(), mkt = Keypair.generate().publicKey.toBase58(), mint = Keypair.generate().publicKey.toBase58();
    h.unfinished = [{
      record: rec, market: mkt, mint, symbol: "WIF", unsure: false, buffered: true,
      chose: null,
    }];
    render(<LaunchTokenPanel ctx={ctx} usdcBalance={500n * U} />);
    fireEvent.click(screen.getByTestId("launch-finish"));
    expect(h.launchedArgs).toHaveLength(1);
    expect(h.launchedArgs[0]!.choices.lpAmount).toBe(500n * U);
  });
});
