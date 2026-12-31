import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";

const run = vi.fn(async () => ({ signature: "s" }));
/** what the chain's records say, read by read; the last answer stays */
const reads: Map<string, Earnings>[] = [];
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async () => (reads.length > 1 ? reads.shift()! : reads[0] ?? new Map()) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/lib/engine/addons/context", () => ({ runPlan: (...a: unknown[]) => run(...(a as [])) }));
vi.mock("@/lib/engine/addons/launcher/open", () => ({ canSignTogether: () => false, sendStep: vi.fn(), signTogether: vi.fn() }));

import { EarningsTotal, MarketEarnings, useClaim } from "@/components/lean/addons/CreatorEarnings";

const k = () => Keypair.generate().publicKey;
const of = (claimable: bigint, claimed: bigint): Earnings => ({ market: k(), record: k(), creator: k(), claimable, claimed, shareBps: 6_800n, liquidityBps: 0n, intoLiquidity: 0n, liquidityWaits: 0n, bufferBps: 1_200n });
/** a record with a part for the creator's liquidity */
const four = (claimable: bigint, claimed: bigint, intoLiquidity: bigint, liquidityWaits: bigint): Earnings => ({ ...of(claimable, claimed), shareBps: 1_600n, liquidityBps: 4_800n, intoLiquidity, liquidityWaits, bufferBps: 1_600n });
const ME = k();
function Page({ list }: { list: Earnings[] }) {
  const [shown, setShown] = useState(list);
  const c = useClaim({} as never, ME, async (fresh) => { if (fresh) setShown((old) => old.map((e) => fresh.get(e.market.toBase58()) ?? e)); });
  list = shown;
  return <><EarningsTotal list={list} c={c} />{list.map((e) => <MarketEarnings key={e.market.toBase58()} e={e} c={c} />)}</>;
}
beforeEach(() => { cleanup(); run.mockReset(); run.mockImplementation(async () => ({ signature: "s" })); reads.length = 0; });
const at = (list: Earnings[], f: (e: Earnings) => Partial<Earnings> = () => ({})) => new Map(list.map((e) => [e.market.toBase58(), { ...e, ...f(e) }]));
const paid = (e: Earnings) => ({ claimable: 0n, claimed: e.claimed + e.claimable });
const id = (e: Earnings) => e.market.toBase58();

describe("creator fees on My markets", () => {
  it("shows what waits and what was claimed, per market and in all", () => {
    const list = [of(108_723n, 0n), of(2_000_000n, 679_540n)];
    render(<Page list={list} />);
    expect(screen.getByTestId("earnings-total-claimable").textContent).toBe("$2.10");
    expect(screen.getByTestId("earnings-total-claimed").textContent).toBe("$0.67");
    expect(screen.getByTestId(`earnings-claimable-${list[0]!.market.toBase58()}`).textContent).toBe("$0.10");
    expect(screen.getByTestId("earnings-total").textContent).toContain("68% of the trading fees is sent to your wallet by a service of ours");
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
    reads.push(at(list), at(list, paid));
    render(<Page list={list} />);
    const b = screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`);
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toBe("$0.10 is in your wallet."));
    await waitFor(() => expect(screen.getByTestId("earnings-total-claimable").textContent).toBe("$0.00"));
    expect(screen.getByTestId("earnings-total-claimed").textContent).toBe("$0.10");
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("a refused claim says so and claims nothing", async () => {
    run.mockRejectedValueOnce(new Error("User rejected the request."));
    const list = [of(108_723n, 0n)];
    reads.push(at(list));
    render(<Page list={list} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${list[0]!.market.toBase58()}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${list[0]!.market.toBase58()}`).textContent).toBe("You declined in your wallet."));
  });
  it("says the amount the record says was paid, not the one on screen before the press", async () => {
    const list = [of(108_723n, 0n)];
    reads.push(at(list, () => ({ claimable: 2_000_000n })), at(list, () => ({ claimable: 0n, claimed: 2_000_000n })));
    render(<Page list={list} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${id(list[0]!)}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${id(list[0]!)}`).textContent).toBe("$2.00 is in your wallet."));
  });
  it("claim all that stops half way says what arrived and what was never sent", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    reads.push(at(list), at(list, (e) => (e.market === list[0]!.market ? paid(e) : {})));
    run.mockResolvedValueOnce({ signature: "s" }).mockRejectedValueOnce(new Error("User rejected the request."));
    render(<Page list={list} />);
    fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("$1.00 arrived. You declined in your wallet. Not sent: 1 other market."));
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("one market refused after another one paid: never 'no money moved' beside what arrived; alone it says so", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n)], after = at(list, (e) => (e.market === list[0]!.market ? paid(e) : {})); reads.push(at(list), after, after, after);
    run.mockResolvedValueOnce({ signature: "s" }).mockRejectedValueOnce(new Error("claim refused (103)"));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toMatch(/^\$1\.00 arrived\. The market did not accept one of the numbers\. Check/)); expect(screen.getByTestId("earnings-said-all").textContent).not.toContain("No money moved");
    cleanup(); const one = [of(1_000_000n, 0n)]; reads.length = 0; reads.push(...Array.from({ length: 6 }, () => at(one))); run.mockReset(); run.mockRejectedValue(new Error("claim refused (103)"));
    render(<Page list={one} />); fireEvent.click(screen.getByTestId(`earnings-claim-${id(one[0]!)}`)); await waitFor(() => expect(screen.getByTestId(`earnings-said-${id(one[0]!)}`).textContent).toContain("No money moved."), { timeout: 8_000 });
  }, 15_000);
  it("what was paid out meanwhile is not sent again", async () => {
    const list = [of(108_723n, 0n)];
    reads.push(at(list, paid));
    render(<Page list={list} />);
    fireEvent.click(screen.getByTestId(`earnings-claim-${id(list[0]!)}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${id(list[0]!)}`).textContent).toContain("paid to you already"));
    expect(run).not.toHaveBeenCalled();
  });
  it("a market with a part for the liquidity: what was paid into it and what is on its way; without one there is no such line", () => {
    const list = [four(100_000n, 0n, 4_000_000n, 500_000n), of(100_000n, 0n)]; render(<Page list={list} />);
    const card = screen.getByTestId(`earnings-${id(list[0]!)}`).textContent!;
    expect(card).toContain("Into your vault: $4.00, $0.50 on its way"); expect(screen.getByTestId(`earnings-liquidity-${id(list[0]!)}`).textContent).toBe("$4.00");
    expect(screen.queryByTestId(`earnings-liquidity-${id(list[1]!)}`)).toBeNull(); expect(screen.getByTestId(`earnings-${id(list[1]!)}`).textContent).not.toContain("Into your vault");
    cleanup(); const paidAll = [four(0n, 0n, 4_000_000n, 0n)]; render(<Page list={paidAll} />); expect(screen.getByTestId(`earnings-${id(paidAll[0]!)}`).textContent).not.toContain("on its way");
  });
  it("the wallet's sums count only what is paid to the wallet, not what goes into the liquidity, whichever market comes first", () => {
    for (const list of [[four(0n, 0n, 4_000_000n, 500_000n), of(2_000_000n, 1_000_000n)], [of(2_000_000n, 1_000_000n), four(0n, 0n, 4_000_000n, 500_000n)]]) {
      render(<Page list={list} />); expect(screen.getByTestId("earnings-total").textContent).toContain("A part of the trading fees is sent to your wallet");
      expect(screen.getByTestId("earnings-total-claimed").textContent).toBe("$1.00"); expect(screen.getByTestId("earnings-total-claimable").textContent).toBe("$2.00"); cleanup();
    }
  });
  it("what stands above several markets does not depend on which one comes first", () => {
    const a = four(0n, 0n, 0n, 0n), b = of(2_000_000n, 0n), said = (list: Earnings[]) => { render(<Page list={list} />); const t = screen.getByTestId("earnings-total").textContent; cleanup(); return t; };
    expect(said([b, a])).toBe(said([a, b]));
  });
});
