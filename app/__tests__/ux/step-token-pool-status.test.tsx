/** ux-1209 F3: step 1 states the price-feed lookup truthfully (checking / found / none + reason), never a blanket ✓. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { StepTokenSelect } from "@/components/create/StepTokenSelect";

// Stable fake mint — valid base58, 44 chars
const DEVNET_MINT = "4RkzTf5WWPVJHuFr8TW7et4SsQwKK1veJqEKdxMNmKyX";
const MAINNET_MINT = "So11111111111111111111111111111111111111112";

const mockPublicKey = {
  toBase58: () => "G7NGnUffoo2bKBY7nGjJmSZq7rSvG4bsJpK931rGQshD",
  equals: () => false,
};

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: null }),
  // One stable connection object, as the real hook returns: a fresh object per render re-ran the
  // validation effect on every render and kept a resolved devnet mint stuck at "loading".
  useConnectionCompat: () => connMock,
}));
const connMock = vi.hoisted(() => ({
  connection: {
    rpcEndpoint: "https://api.devnet.solana.com",
    getAccountInfo: async () => null,
    getParsedAccountInfo: async () => ({ value: null }),
  },
}));

const tokenMetaMock = vi.hoisted(() => ({ value: null as null | { name: string; symbol: string; decimals: number } }));
vi.mock("@/hooks/useTokenMeta", () => ({
  useTokenMeta: () => tokenMetaMock.value,
}));

vi.mock("@/lib/config", () => ({
  getNetwork: () => "devnet",
}));

vi.mock("@solana/spl-token", () => ({
  getAssociatedTokenAddress: vi.fn(),
  getAccount: vi.fn(),
  TOKEN_PROGRAM_ID: { toBase58: () => "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", equals: () => true },
  TOKEN_2022_PROGRAM_ID: { toBase58: () => "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", equals: () => false },
}));

vi.mock("@/lib/parseAmount", () => ({
  formatHumanAmount: (amount: bigint, _decimals: number) => amount.toString(),
}));


async function renderWith(poolStatus?: { state: "checking" | "found" | "none" | "error"; reason?: string | null }) {
  tokenMetaMock.value = { name: "Stairway to gold", symbol: "GOLD", decimals: 6 };
  render(<StepTokenSelect mintAddress={DEVNET_MINT} onMintChange={vi.fn()} onTokenResolved={vi.fn()} onBalanceChange={vi.fn()} onMintNetworkValidChange={vi.fn()} onContinue={vi.fn()} canContinue={true} poolStatus={poolStatus} />);
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(screen.getByText("Stairway to gold")).toBeTruthy();
}

describe("StepTokenSelect pool status (F3)", () => {
  it("while the lookup runs it says it is looking, not ✓ priced", async () => {
    await renderWith({ state: "checking" });
    expect(screen.getByTestId("token-pool-status").dataset.state).toBe("checking");
    expect(screen.queryByText(/Priced off this token/)).toBeNull();
  });
  it("a failed lookup shows the reason in step 1 instead of a ✓", async () => {
    await renderWith({ state: "none", reason: "Couldn't verify which DEX these pools are on right now. Try again in a moment." });
    const el = screen.getByTestId("token-pool-status");
    expect(el.textContent).toMatch(/can't be launched on devnet/);
    expect(el.textContent).toMatch(/Couldn't verify which DEX/);
    expect(screen.queryByText(/Priced off this token/)).toBeNull();
  });
  it("a lookup that failed says it couldn't check, not ✓ and not 'can't be launched'", async () => {
    await renderWith({ state: "error", reason: "We couldn't check this token's price feed just now (the lookup failed), so we can't tell yet whether it can launch. Clear the address and paste it again to retry." });
    const el = screen.getByTestId("token-pool-status");
    expect(el.dataset.state).toBe("error");
    expect(el.textContent).toMatch(/couldn't check/);
    expect(el.textContent).not.toMatch(/can't be launched/);
  });
  it("a found pool keeps the ✓ line", async () => {
    await renderWith({ state: "found" });
    expect(screen.getByText(/Priced off this token/)).toBeTruthy();
  });
});
