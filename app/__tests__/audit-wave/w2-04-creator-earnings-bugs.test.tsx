// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #6:
 * `CreatorEarnings.tsx` `useClaim`:
 *  - Repro A: `said` is NOT cleared or scoped by wallet! Switching from Wallet A to Wallet B after
 *    Wallet A claimed "all" leaks Wallet A's "$3.00 is in your wallet." onto Wallet B's screen.
 *  - Repro B: Non-batch wallets (`canSignTogether === false`, e.g. Ledger/WalletConnect) still abort
 *    Claim All on Market #3 when the keeper already claimed Market #2 after `planClaim` built its tx
 *    (program throws EngineRefusal/custom error, NOT `Error(NOTHING_TO_CLAIM)`).
 */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { EngineRefusal } from "@/lib/engine/addons/context";

const mocks = vi.hoisted(() => ({
  wallet: { publicKey: null as PublicKey | null, signAllTransactions: undefined as any },
  reads: [] as (Map<string, Earnings> | null)[],
  planClaim: vi.fn(),
  runPlan: vi.fn(),
  canSignTogether: vi.fn(() => false),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({
  ...(await o<object>()),
  readEarnings: async () => { const r = mocks.reads.length > 1 ? mocks.reads.shift() : mocks.reads[0]; if (r === null) throw new Error("503"); return r ?? new Map(); }, // null: a read that fails
  planClaim: (...a: unknown[]) => mocks.planClaim(...a),
}));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mocks.runPlan(...a) }));
vi.mock("@/lib/engine/addons/launcher/open", async (o) => ({ ...(await o<object>()), canSignTogether: () => mocks.canSignTogether() }));

import { EarningsTotal, MarketEarnings, useClaim } from "@/components/lean/addons/CreatorEarnings";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";

const k = () => Keypair.generate().publicKey;
const mk = (claimable: bigint, claimed: bigint, creator: PublicKey): Earnings => ({ market: k(), record: k(), creator, claimable, claimed, shareBps: 6_800n, bufferBps: 1_200n, liquidityBps: 0n, intoLiquidity: 0n, liquidityWaits: 0n });
const mapOf = (list: Earnings[], f: (e: Earnings) => Partial<Earnings> = () => ({})) => new Map(list.map((e) => [e.market.toBase58(), { ...e, ...f(e) }]));

function Page({ list, wallet }: { list: Earnings[]; wallet: PublicKey }) {
  const [shown, setShown] = useState(list);
  const c = useClaim({} as never, wallet, async (fresh) => { if (fresh) setShown((old) => old.map((e) => fresh.get(e.market.toBase58()) ?? e)); });
  return <><EarningsTotal list={list} c={c} />{shown.map((e) => <MarketEarnings key={e.market.toBase58()} e={e} c={c} />)}</>;
}

describe("aw2-04: CreatorEarnings useClaim wallet leak & sequential keeper-paid abort", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reads.length = 0;
    mocks.canSignTogether.mockReturnValue(false);
    mocks.planClaim.mockImplementation(async () => ({ label: "claim", signers: [], instructions: [] }));
    mocks.runPlan.mockImplementation(async (_d: any, _l: any, plan: () => Promise<any>) => { await plan(); return { signature: "sig" }; });
  });
  afterEach(() => { cleanup(); act(() => __clearToastsForTest()); });

  it("control: sequential Claim all sends all 3 markets when none are claimed by keeper mid-flight", async () => {
    const w = k(), list = [mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w)];
    mocks.wallet = { publicKey: w, signAllTransactions: undefined };
    mocks.reads.push(mapOf(list), mapOf(list, (e) => ({ claimable: 0n, claimed: e.claimable })));
    render(<Page list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("$3.00 is in your wallet."));
    expect(mocks.runPlan).toHaveBeenCalledTimes(3);
  });

  it("repro A: switching from Wallet A to Wallet B leaks Wallet A's '$3.00 is in your wallet.' onto Wallet B's EarningsTotal", async () => {
    const wA = k(), wB = k();
    const listA = [mk(1_500_000n, 0n, wA), mk(1_500_000n, 0n, wA)];
    const listB = [mk(5_000_000n, 0n, wB), mk(5_000_000n, 0n, wB)];
    mocks.wallet = { publicKey: wA, signAllTransactions: undefined };
    mocks.reads.push(mapOf(listA), mapOf(listA, (e) => ({ claimable: 0n, claimed: e.claimable })));

    const { rerender } = render(<Page list={listA} wallet={wA} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("$3.00 is in your wallet."));

    // Switch to Wallet B
    mocks.wallet = { publicKey: wB, signAllTransactions: undefined };
    rerender(<Page list={listB} wallet={wB} />);

    // Wallet B never claimed anything — must NOT see Wallet A's "$3.00 is in your wallet."!
    expect(screen.queryByTestId("earnings-said-all")).toBeNull();
  });

  it("repro B: non-batch wallet Claim all aborts Market #3 when keeper pays Market #2 after planClaim (program error code)", async () => {
    const w = k(), list = [mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w)];
    mocks.wallet = { publicKey: w, signAllTransactions: undefined };
    mocks.reads.push(
      mapOf(list),
      mapOf(list, (e) => (e === list[2] ? {} : { claimable: 0n, claimed: 1_000_000n })),
    );
    mocks.runPlan
      .mockResolvedValueOnce({ signature: "sig0" })
      .mockRejectedValueOnce(new EngineRefusal(912, "nothing to claim", "claim"))
      .mockResolvedValueOnce({ signature: "sig2" });

    render(<Page list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all")).toBeTruthy());

    // Expected: Market #2's on-chain refusal must NOT abort Market #3!
    expect(mocks.runPlan).toHaveBeenCalledTimes(3);
  });

  it.each([["cannot be read", true], ["are behind", false]])("one market was paid, the next was refused, and the records %s: what was claimed is said, never that no money moved (small-fixes-1231)", async (_what, unread) => {
    const w = k(), list = [mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w)];
    mocks.wallet = { publicKey: w, signAllTransactions: undefined };
    mocks.reads.push(mapOf(list), unread ? null : mapOf(list));
    mocks.runPlan.mockResolvedValueOnce({ signature: "sig0" }).mockRejectedValueOnce(new Error("custom program error: 0x12"));
    render(<><Page list={list} wallet={w} /><Toaster /></>);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("Claimed from 1 market. The amount shows in a moment. The network refused this. Reload the page and try again."), { timeout: 8_000 });
    expect(document.body.textContent).not.toContain("No money moved"); expect(document.body.textContent).toContain("Money moved.");
  }, 12_000);

  it("nothing was paid and the program refused: that no money moved stays said", async () => {
    const w = k(), list = [mk(1_000_000n, 0n, w), mk(1_000_000n, 0n, w)];
    mocks.wallet = { publicKey: w, signAllTransactions: undefined }; mocks.reads.push(mapOf(list)); mocks.runPlan.mockRejectedValue(new Error("custom program error: 0x12"));
    render(<Page list={list} wallet={w} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("The network refused this. No money moved. Reload the page and try again."));
  });
});
