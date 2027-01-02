// @vitest-environment happy-dom
/**
 * Repro + Control for BufferPanel / BufferAdd wallet-switch state leak:
 * `BufferStakes` fixed `people-04` by adding `key={`${me}:${k}`}` to its child `BufferPanel`,
 * but `BufferPanel` itself and `BufferAdd` (rendered on `/trade` and `/my-markets`) never reset
 * `said` when `wallet` changes, AND `BufferAdd` renders `<BufferPanel>` with NO `key`!
 * So when Wallet A adds to or asks/takes from a market's loss buffer and the user switches to
 * Wallet B on the same market, Wallet B sees Wallet A's "$100.00 added." / "It is in your wallet."!
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  wallet: { publicKey: null as PublicKey | null, signTransaction: async (t: any) => t },
  runPlan: vi.fn(async () => ({ signature: "sig-buf", plan: { label: "buffer" } })),
  rowsByWallet: new Map<string, any[]>(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mocks.runPlan(...a) }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({
  ...(await o<object>()),
  readBuffers: async (_ctx: any, w: PublicKey) => mocks.rowsByWallet.get(w.toBase58()) ?? [],
  readBuffer: async () => ({ money: 500_000_000n, minDeposit: 1_000_000n }),
  planBufferAsk: async () => ({ label: "ask", signers: [], instructions: [] }),
  planBufferAdd: async () => ({ label: "add", signers: [], instructions: [] }),
  bufferState: () => ({ at: "in" }),
  bufferWait: () => "1 hour",
}));

import { BufferPanel } from "@/components/lean/addons/BufferPanel";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

describe("aw2-09: BufferPanel leaks Wallet A's action status ('said') onto Wallet B on /my-markets and /trade", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.rowsByWallet.clear(); });
  afterEach(() => cleanup());

  it("control: before any action is pressed, switching from Wallet A to Wallet B shows no stale status message", async () => {
    const wA = k(), wB = k(), mkt = k(), dex = k();
    mocks.wallet = { publicKey: wA, signTransaction: async (t) => t };
    mocks.rowsByWallet.set(wA.toBase58(), [{ address: k(), worth: 100n * U, pool: { market: mkt, pool: { dex } }, receipt: { shares: 100n } }]);
    mocks.rowsByWallet.set(wB.toBase58(), [{ address: k(), worth: 50n * U, pool: { market: mkt, pool: { dex } }, receipt: { shares: 50n } }]);
    const { rerender } = render(<BufferPanel ctx={{} as any} wallet={wA} market={mkt} />, { wrapper: wrap });
    await waitFor(() => expect(screen.getByTestId("buffer-ask")).toBeTruthy());
    mocks.wallet = { publicKey: wB, signTransaction: async (t) => t };
    rerender(<BufferPanel ctx={{} as any} wallet={wB} market={mkt} />);
    await waitFor(() => expect(screen.getByTestId("buffer-worth").textContent).toContain("$50"));
    expect(screen.queryByTestId("buffer-said")).toBeNull();
  });

  it("repro: Wallet A presses 'Ask for it back' -> switching to Wallet B on the same market displays Wallet A's 'Asked...' status on Wallet B (even if Wallet B has no buffer at all!)", async () => {
    const wA = k(), wB = k(), mkt = k(), dex = k();
    mocks.wallet = { publicKey: wA, signTransaction: async (t) => t };
    mocks.rowsByWallet.set(wA.toBase58(), [{ address: k(), worth: 100n * U, pool: { market: mkt, pool: { dex } }, receipt: { shares: 100n } }]);
    mocks.rowsByWallet.set(wB.toBase58(), []); // Wallet B has NO loss buffer at all!

    const { rerender } = render(<BufferPanel ctx={{} as any} wallet={wA} market={mkt} />, { wrapper: wrap });
    await waitFor(() => expect(screen.getByTestId("buffer-ask")).toBeTruthy());
    fireEvent.click(screen.getByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(screen.getByTestId("buffer-out-submit"));
    await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toContain("Withdrawal asked."));

    // Switch to Wallet B (same market card on /my-markets or BufferAdd on /trade)
    mocks.wallet = { publicKey: wB, signTransaction: async (t) => t };
    rerender(<BufferPanel ctx={{} as any} wallet={wB} market={mkt} />);
    await waitFor(() => expect(screen.queryByTestId("buffer-ask")).toBeNull());

    // Wallet B has NO loss buffer and never pressed anything — must NOT see Wallet A's panel or "Withdrawal asked." message!
    expect(screen.queryByTestId("buffer-said")).toBeNull();
  });
});
