// @vitest-environment happy-dom
/**
 * Persona 4 (depositor wanting out on worst day) & Persona 5 (returning after a week with old + new market):
 * 1) BufferStakes `seen` ref leaks Wallet A's buffer panel & `said` message into Wallet B on wallet switch.
 * 2) LeanPortfolio `#positions` tab omits ClosedSeats -> returning user with open position in a market off the list sees "No open positions."
 * 3) LeanWallet faucet claim never refreshes `sol` SWR balance (and button omits SOL).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({
  wallet: null as PublicKey | null,
  stakesByWallet: new Map<string, StakeView[]>(),
  solLamports: 0,
  tokenBalance: 0n as bigint | null,
  faucetClaimed: false,
  leftSeats: [] as unknown[],
}));

vi.mock("@percolator/lean", async (orig) => ({
  ...(await orig<object>()),
  readStake: async () => ({ stake: (h.stakesByWallet.get(h.wallet?.toBase58() ?? "") ?? [])[0] }),
  poolWithdrawIxs: async () => [],
  poolRequestIxs: async () => [],
  poolCancelIxs: async () => [],
  poolDepositIxs: async () => [],
}));
vi.mock("@solana/spl-token", async (orig) => ({
  ...(await orig<object>()),
  getAssociatedTokenAddressSync: () => Keypair.generate().publicKey,
}));
vi.mock("@/lib/engine/addons/my-money", () => ({
  readBuffers: async (_c: unknown, w: PublicKey) => h.stakesByWallet.get(w.toBase58()) ?? [],
  readLeft: async () => ({ left: h.leftSeats, unread: 0 }),
}));
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: h.wallet, signTransaction: async <T,>(t: T) => t }),
}));
vi.mock("@/lib/engine/addons/context", async (orig) => ({
  ...(await orig<object>()),
  runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => {
    const p = await plan();
    return { plan: p, signature: "sig" };
  },
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({
    adapter: { seatsOnly: true },
    info: { quoteMint: Keypair.generate().publicKey },
    error: null,
    connection: { getBalance: async () => h.solLamports },
    addons: { ctx, caps: { tokenMarkets: true }, error: null, loaded: true },
  }),
  useLeanAccount: () => ({
    wallet: h.wallet,
    tokenBalance: h.tokenBalance,
    account: null,
    error: null,
    actions: { busy: null, status: null, error: null },
    refresh: async () => { h.tokenBalance = 2_500_000_000n; },
  }),
  useLeanMarkets: () => ({
    items: [],
    ordered: [],
    error: null,
    addonsError: null,
    busy: null,
    status: null,
    actionError: null,
    lpResults: [], pressCount: 0,
    refresh: async () => {},
  }),
  useLeanAppFaucet: () => ({
    enabled: true,
    busy: false,
    msg: h.faucetClaimed ? "Test USDC sent, plus 0.25 SOL for fees." : null,
    claim: async () => { h.faucetClaimed = true; h.solLamports = 250_000_000; },
  }),
}));

import { BufferStakes } from "@/components/lean/addons/BufferPanel";
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";
import LeanWallet from "@/components/lean/app/pages/LeanWallet";

const key = () => Keypair.generate().publicKey;
const U = 1_000_000n;
const dex = key(), riskProg = key(), coreProg = key(), insProg = key(), marketA = key();
const ctx = {
  conn: { getSlot: async () => 0, getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => null) }, // no settings at any address: nobody here made these markets, so the starting-stake rule holds nothing
  dep: { risk: { program: riskProg } },
  lean: { deployment: { programs: { percolator: coreProg, insuranceModule: insProg }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key() }) } },
} as never;

const mkStake = (market: PublicKey): StakeView => {
  const worth = 100n * U, shares = 100n * U;
  return {
    address: key(),
    receipt: { shares },
    pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 1_500n, slot: 1_000n, cash: worth, money: worth, pool: { totalShares: shares, dex } },
    worth,
    cooldownUntil: 0n,
    request: { shares, most: worth, unlockSlot: 900n },
  } as never;
};

beforeEach(() => {
  h.wallet = key();
  h.stakesByWallet.clear();
  h.solLamports = 0;
  h.tokenBalance = 0n;
  h.faucetClaimed = false;
  h.leftSeats = [];
  window.history.replaceState(null, "", "/portfolio");
});
afterEach(() => { cleanup(); });

describe("P4 & P5: Portfolio, Buffer, Wallet real-user failures", () => {
  it("REPRO (Idea #8): switching from Wallet A (with buffer) to Wallet B (no buffer) leaks Wallet A's buffer panel & withdrawal message onto Wallet B", async () => {
    const walletA = key(), walletB = key();
    h.wallet = walletA;
    h.stakesByWallet.set(walletA.toBase58(), [mkStake(marketA)]);
    h.stakesByWallet.set(walletB.toBase58(), []);

    const ui = (w: PublicKey) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BufferStakes ctx={ctx} wallet={w} named={() => ({ name: "OLD-BONK", mint: null })} />
      </SWRConfig>
    );
    const { rerender } = render(ui(walletA));
    const takeBtn = await screen.findByTestId("buffer-take");
    fireEvent.click(takeBtn);
    await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toContain("It is in your wallet."));

    // Now switch to Wallet B (who has ZERO buffer in OLD-BONK)
    h.wallet = walletB;
    rerender(ui(walletB));
    await new Promise((r) => setTimeout(r, 30));

    // Expected: Wallet B must NOT see Wallet A's OLD-BONK buffer panel or "It is in your wallet."
    expect(screen.queryByTestId(`buffer-${marketA.toBase58()}`)).toBeNull();
  });

  it("CONTROL (Idea #8): mounting BufferStakes fresh with Wallet B shows nothing when Wallet B has no buffers", async () => {
    const walletB = key();
    h.wallet = walletB;
    h.stakesByWallet.set(walletB.toBase58(), []);
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BufferStakes ctx={ctx} wallet={walletB} named={() => ({ name: "OLD-BONK", mint: null })} />
      </SWRConfig>,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("buffer-stakes")).toBeNull();
  });

  it("REPRO (Idea #5a): returning user with open position in a market off the list clicks Portfolio -> Positions and is told 'No open positions.'", async () => {
    const oldMarket = key(), oldSeat = key(), oldCfg = key();
    h.leftSeats = [{
      address: oldSeat,
      rcfg: oldCfg,
      pool: { market: oldMarket, cfg: oldCfg, dex: key() },
      worth: 450n * U,
      position: { side: "long", notional: 900n * U, closeSize: 9n * U },
      steps: ["close"],
      wait: null,
    }];
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <LeanPortfolio />
      </SWRConfig>,
    );
    // one page without tabs: the old market's position stands with the positions
    await screen.findByTestId("closed-seat-position");
    // it must NOT claim "No open positions." while the user has an open $900 long in an old market!
    expect(screen.queryByText("No open positions.")).toBeNull();
    expect(screen.queryByTestId("lean-no-positions")).toBeNull();
    expect((await screen.findByTestId("closed-seat-position")).textContent).toContain("long");
  });

  it("CONTROL (Idea #5a): on Portfolio -> Overview, the same open position IS displayed", async () => {
    const oldMarket = key(), oldSeat = key(), oldCfg = key();
    h.leftSeats = [{
      address: oldSeat, rcfg: oldCfg, pool: { market: oldMarket, cfg: oldCfg, dex: key() },
      worth: 450n * U, position: { side: "long", notional: 900n * U, closeSize: 9n * U }, steps: ["close"], wait: null,
    }];
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanPortfolio /></SWRConfig>);
    expect((await screen.findByTestId("closed-seat-position")).textContent).toContain("long");
  });

  it("REPRO (Idea #13): claiming faucet on /wallet updates SOL on chain from 0 -> 0.25 SOL, so /wallet must refresh displayed SOL balance", async () => {
    h.solLamports = 0;
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <LeanWallet />
      </SWRConfig>,
    );
    await waitFor(() => expect(screen.getByTestId("lean-wallet-sol").textContent).toBe("0 SOL"));
    fireEvent.click(screen.getByTestId("lean-wallet-faucet-claim"));
    // After claim resolves, chain balance is 0.25 SOL; wait briefly for any refresh
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.getByTestId("lean-wallet-sol").textContent).toBe("0.25 SOL");
  });

  it("CONTROL (Idea #13): when /wallet mounts with 0.25 SOL already on chain, it displays '0.25 SOL'", async () => {
    h.solLamports = 250_000_000;
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanWallet /></SWRConfig>);
    await waitFor(() => expect(screen.getByTestId("lean-wallet-sol").textContent).toBe("0.25 SOL"));
  });
});
