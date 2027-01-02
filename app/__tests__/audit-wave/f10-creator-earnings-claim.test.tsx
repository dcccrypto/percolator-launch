// @vitest-environment happy-dom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";

const earnMocks = vi.hoisted(() => ({
  wallet: { publicKey: null as PublicKey | null, signAllTransactions: undefined as any },
  reads: [] as Map<string, Earnings>[],
  planClaim: vi.fn(),
  runPlan: vi.fn(),
  signTogether: vi.fn(),
  sendStep: vi.fn(),
  canSignTogether: vi.fn(() => false),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => earnMocks.wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({
  ...(await o<object>()),
  readEarnings: async () => (earnMocks.reads.length > 1 ? earnMocks.reads.shift()! : earnMocks.reads[0] ?? new Map()),
  planClaim: (...a: unknown[]) => earnMocks.planClaim(...a),
}));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => earnMocks.runPlan(...a) }));
vi.mock("@/lib/engine/addons/launcher/open", async (o) => ({ ...(await o<object>()), canSignTogether: () => earnMocks.canSignTogether(), signTogether: (...a: unknown[]) => earnMocks.signTogether(...a), sendStep: (...a: unknown[]) => earnMocks.sendStep(...a) }));

import { EarningsTotal, MarketEarnings, useClaim } from "@/components/lean/addons/CreatorEarnings";
import { NOTHING_TO_CLAIM } from "@/lib/engine/addons/launcher/earnings";

const k = () => Keypair.generate().publicKey;
const of = (claimable: bigint, claimed: bigint, creator = k()): Earnings => ({ market: k(), record: k(), creator, claimable, claimed, shareBps: 6_800n, bufferBps: 1_200n, liquidityBps: 0n, intoLiquidity: 0n, liquidityWaits: 0n });
const at = (list: Earnings[], f: (e: Earnings) => Partial<Earnings> = () => ({})) => new Map(list.map((e) => [e.market.toBase58(), { ...e, ...f(e) }]));

function ClaimPage({ list, wallet }: { list: Earnings[]; wallet: PublicKey }) {
  const [shown, setShown] = useState(list);
  const c = useClaim({} as never, wallet, async (fresh) => { if (fresh) setShown((old) => old.map((e) => fresh.get(e.market.toBase58()) ?? e)); });
  return <><EarningsTotal list={shown} c={c} />{shown.map((e) => <MarketEarnings key={e.market.toBase58()} e={e} c={c} />)}</>;
}

describe("F10: CreatorEarnings useClaim batch abort, wrong unsent count, and NOTHING_TO_CLAIM false 'Claimed'", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    earnMocks.reads.length = 0;
    earnMocks.canSignTogether.mockReturnValue(false);
    earnMocks.planClaim.mockImplementation(async () => ({ label: "claim", signers: [], instructions: [] }));
    earnMocks.runPlan.mockImplementation(async (_d: any, _l: any, plan: () => Promise<any>) => { await plan(); return { signature: "s" }; });
  });
  afterEach(() => cleanup());

  it("control: normal batch Claim all sends all 3 markets and reports total arrived", async () => {
    const w = k();
    earnMocks.wallet = { publicKey: w, signAllTransactions: vi.fn() };
    earnMocks.canSignTogether.mockReturnValue(true);
    const list = [of(1_000_000n, 0n, w), of(1_000_000n, 0n, w), of(1_000_000n, 0n, w)];
    earnMocks.reads.push(at(list), at(list, (e) => ({ claimable: 0n, claimed: e.claimable })));
    earnMocks.signTogether.mockResolvedValueOnce({ plans: [{}, {}, {}], send: vi.fn() });
    earnMocks.sendStep.mockResolvedValue("sig");
    render(<ClaimPage list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("$3.00 is in your wallet."));
    expect(earnMocks.sendStep).toHaveBeenCalledTimes(3);
  });

  it("a payout into another account of the creator's is not called money in the wallet's balance", async () => {
    const w = k();
    earnMocks.wallet = { publicKey: w };
    earnMocks.planClaim.mockImplementation(async () => ({ label: "claim", signers: [], instructions: [], aside: true }));
    const list = [of(1_000_000n, 0n, w)];
    earnMocks.reads.push(at(list), at(list, (e) => ({ claimable: 0n, claimed: e.claimable })));
    render(<ClaimPage list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toBe("$1.00 arrived in a second test USDC account of your wallet. The balance this site shows does not count it."));
  });

  it("repro-a: batch Claim all aborts Market #3 when keeper already claimed Market #2", async () => {
    const w = k();
    earnMocks.wallet = { publicKey: w, signAllTransactions: vi.fn() };
    earnMocks.canSignTogether.mockReturnValue(true);
    const list = [of(1_000_000n, 0n, w), of(1_000_000n, 0n, w), of(1_000_000n, 0n, w)];
    earnMocks.reads.push(at(list), at(list, (e) => (e === list[0] ? { claimable: 0n, claimed: 1_000_000n } : {})));
    earnMocks.signTogether.mockResolvedValueOnce({ plans: [{}, {}, {}], send: vi.fn() });
    earnMocks.sendStep.mockResolvedValueOnce("sig0").mockRejectedValueOnce(new Error("custom program error: 0x390")).mockResolvedValueOnce("sig2");
    render(<ClaimPage list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all")).toBeTruthy());
    expect(earnMocks.sendStep).toHaveBeenCalledTimes(3);
  });

  it("repro-b: sequential claim increments done++ even when NOTHING_TO_CLAIM is caught -> falsely says 'Claimed'", async () => {
    const w = k();
    earnMocks.wallet = { publicKey: w, signAllTransactions: undefined };
    const list = [of(1_000_000n, 0n, w)];
    earnMocks.reads.push(at(list), at(list), at(list), at(list));
    earnMocks.planClaim.mockRejectedValueOnce(new Error(NOTHING_TO_CLAIM));
    render(<ClaimPage list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`)).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toContain("paid to you already");
  });

  it("repro-c: declining batch Claim all (3 markets) reports 'Not sent: 2 other markets' instead of 3", async () => {
    const w = k();
    earnMocks.wallet = { publicKey: w, signAllTransactions: vi.fn() };
    earnMocks.canSignTogether.mockReturnValue(true);
    const list = [of(1_000_000n, 0n, w), of(1_000_000n, 0n, w), of(1_000_000n, 0n, w)];
    earnMocks.reads.push(at(list), at(list));
    earnMocks.signTogether.mockRejectedValueOnce(new Error("User rejected the request."));
    render(<ClaimPage list={list} wallet={w} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all")).toBeTruthy());
    expect(screen.getByTestId("earnings-said-all").textContent).not.toContain("2 other markets");
  });
});
