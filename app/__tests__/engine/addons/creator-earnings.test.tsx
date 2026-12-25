import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";

const run = vi.fn(async () => ({ signature: "s" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/lib/engine/addons/context", () => ({ runPlan: (...a: unknown[]) => run(...(a as [])) }));
vi.mock("@/lib/engine/addons/launcher/open", () => ({ canSignTogether: () => false, sendStep: vi.fn(), signTogether: vi.fn() }));

import { EarningsTotal, MarketEarnings, useClaim } from "@/components/lean/addons/CreatorEarnings";

const k = () => Keypair.generate().publicKey;
const of = (claimable: bigint, claimed: bigint): Earnings => ({ market: k(), record: k(), creator: k(), claimable, claimed, shareBps: 6_800n });
function Page({ list }: { list: Earnings[] }) {
  const c = useClaim({} as never, k(), async () => {});
  return <><EarningsTotal list={list} c={c} />{list.map((e) => <MarketEarnings key={e.market.toBase58()} e={e} c={c} />)}</>;
}
beforeEach(() => { cleanup(); run.mockClear(); });

describe("creator fees on My markets", () => {
  it("shows what waits and what was claimed, per market and in all", () => {
    const list = [of(108_723n, 0n), of(2_000_000n, 679_540n)];
    render(<Page list={list} />);
    expect(screen.getByTestId("earnings-total-claimable").textContent).toBe("$2.10");
    expect(screen.getByTestId("earnings-total-claimed").textContent).toBe("$0.67");
    expect(screen.getByTestId(`earnings-claimable-${list[0]!.market.toBase58()}`).textContent).toBe("$0.10");
    expect(screen.getByTestId("earnings-total").textContent).toContain("68% of the trading fees is yours");
    expect(screen.getByTestId("earnings-claim-all").textContent).toContain("Claim all (2)");
  });
  it("a small amount is never shown as nothing, and nothing to claim cannot be pressed", () => {
    const list = [of(5_000n, 0n), of(0n, 100_000n)];
    render(<Page list={list} />);
    expect(screen.getByTestId(`earnings-claimable-${list[0]!.market.toBase58()}`).textContent).toBe("under $0.01");
    expect((screen.getByTestId(`earnings-claim-${list[1]!.market.toBase58()}`) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("earnings-claim-all")).toBeNull();
  });
  it("one press claims that market once and says what arrived", async () => {
    const list = [of(108_723n, 0n)];
    render(<Page list={list} />);
    const b = screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`);
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toBe("$0.10 is in your wallet."));
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("a refused claim says so and claims nothing", async () => {
    run.mockRejectedValueOnce(new Error("User rejected the request."));
    const list = [of(108_723n, 0n)];
    render(<Page list={list} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toBe("You declined in your wallet."));
  });
});
