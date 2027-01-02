import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { NOT_THIS_MARKET, type Earnings } from "@/lib/engine/addons/launcher/earnings";

const run = vi.fn(async () => ({ signature: "s" }));
/** what the chain's records say, read by read; the last answer stays */
const reads: Map<string, Earnings>[] = [];
/** the markets whose plan cannot be made (their read fails), and those whose plan makes a second account of the wallet */
const unreadable = new Set<string>(), asideMarkets = new Set<string>();
/** the markets that the node answers for: another market stands at their address now. And whether the wallet signs all claims at once */
const gone = new Set<string>(), together = { on: false };
/** the program says that there is nothing left to claim: somebody else was first */
const claimedByOther = async () => { throw new Error("custom program error: 0x38d"); };
/** the label of each plan that was sent, in order */
const built: string[] = [];
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async () => (reads.length > 1 ? reads.shift()! : reads[0] ?? new Map()), planClaim: async (_: unknown, a: { record: { toBase58(): string } }) => { const id = a.record.toBase58(); if (unreadable.has(id)) throw new Error("account read failed"); if (gone.has(id)) throw new Error(NOT_THIS_MARKET); return { label: id, instructions: [], signers: [], aside: asideMarkets.has(id) }; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/lib/engine/addons/context", () => ({ runPlan: (...a: unknown[]) => run(...(a as [])) }));
vi.mock("@/lib/engine/addons/launcher/open", () => ({ canSignTogether: () => together.on, sendStep: vi.fn(), signTogether: vi.fn() }));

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
beforeEach(() => { cleanup(); run.mockReset(); run.mockImplementation(async () => ({ signature: "s" })); reads.length = 0; unreadable.clear(); asideMarkets.clear(); built.length = 0; gone.clear(); together.on = false; });
/** runPlan as the app has it: the builder runs first, and its plan is sent */
const builds = (async (_d: unknown, _l: unknown, make: () => Promise<{ label: string }>) => { built.push((await make()).label); return { signature: "s" }; }) as never;
/** the wallet says no after the builder ran */
const says = (async (_d: unknown, _l: unknown, make: () => Promise<unknown>) => { await make(); throw new Error("User rejected the request."); }) as never;
const at = (list: Earnings[], f: (e: Earnings) => Partial<Earnings> = () => ({})) => new Map(list.map((e) => [e.market.toBase58(), { ...e, ...f(e) }]));
const paid = (e: Earnings) => ({ claimable: 0n, claimed: e.claimed + e.claimable });
const id = (e: Earnings) => e.market.toBase58();
const rec = (e: Earnings) => e.record.toBase58(); // what planClaim is given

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
  it("one after the other: a market that cannot be read is skipped, the one after it is claimed, and the page says what was not sent", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    unreadable.add(rec(list[1]!));
    reads.push(at(list), at(list, (e) => (e.market === list[1]!.market ? {} : paid(e))));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 1 other market."));
    expect(built).toEqual([rec(list[0]!), rec(list[2]!)]); expect(run).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("earnings-said-all").textContent).toContain("$2.00 arrived.");
  });
  it("one after the other: when the wallet says no at the second of three, the third is not asked", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    reads.push(at(list), at(list, (e) => (e.market === list[0]!.market ? paid(e) : {})));
    run.mockImplementationOnce(builds).mockImplementationOnce(says);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("You declined in your wallet."));
    expect(run).toHaveBeenCalledTimes(2); expect(built).toEqual([rec(list[0]!)]);
    expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 1 other market.");
  });
  it("one after the other: when two in a row cannot be read, the rest are not asked and all are said not sent", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    for (const e of list) unreadable.add(rec(e));
    reads.push(at(list));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 4 markets."));
    expect(run).toHaveBeenCalledTimes(2); expect(built).toEqual([]);
  });
  it.each([["one after the other", false], ["signed together", true]])("%s: two markets in a row that answer for themselves do not stop the ones behind them", async (_, on) => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    gone.add(rec(list[0]!)); gone.add(rec(list[1]!)); together.on = on;
    reads.push(at(list), at(list, (e) => (gone.has(rec(e)) ? {} : paid(e))));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 2 other markets."));
    expect(screen.getByTestId("earnings-said-all").textContent).toContain("$2.00 arrived.");
  });
  it("a market that the read after the claim leaves out: no sum is said, not a low one", async () => {
    const list = [of(2_000_000n, 0n), of(2_000_000n, 0n), of(2_000_000n, 0n)];
    reads.push(at(list), at(list.slice(0, 2), paid));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("Claimed. The amount shows in a moment."), { timeout: 6_000 });
  }, 10_000);
  it("a confirmed claim that the check read leaves out does not turn the answer into a refusal", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n)];
    reads.push(at(list), at(list.slice(1), paid), at(list, paid));
    run.mockImplementationOnce(builds).mockImplementationOnce(claimedByOther);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toBe("$2.00 is in your wallet."));
  });
  it("refused, and the read after it shows nothing waiting: it is said to be paid", async () => {
    const list = [of(1_000_000n, 0n)];
    reads.push(at(list), at(list, paid));
    run.mockImplementation(claimedByOther);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId(`earnings-claim-${id(list[0]!)}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${id(list[0]!)}`).textContent).toBe("$1.00 is in your wallet."));
  });
  it("two markets that cannot be read for different reasons: the first reason is the one said", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n)];
    gone.add(rec(list[0]!)); unreadable.add(rec(list[1]!));
    reads.push(at(list));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain(NOT_THIS_MARKET));
    expect(screen.getByTestId("earnings-said-all").textContent).not.toContain("account read failed");
  });
  it("a second account and a failure: the sentence says the money went into the second account, and what was not sent", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n)];
    asideMarkets.add(rec(list[0]!));
    reads.push(at(list), at(list, (e) => (e.market === list[0]!.market ? paid(e) : {})));
    run.mockImplementationOnce(builds).mockImplementationOnce(says);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("You declined in your wallet."));
    expect(screen.getByTestId("earnings-said-all").textContent).toBe("$1.00 arrived in a second test USDC account of your wallet. The balance this site shows does not count it. You declined in your wallet.");
  });
  it("one market that cannot be read, and the read after it leaves it out: it is not said to be paid", async () => {
    const list = [of(1_000_000n, 0n)];
    unreadable.add(rec(list[0]!));
    reads.push(at(list), new Map());
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId(`earnings-claim-${id(list[0]!)}`));
    await waitFor(() => expect(screen.getByTestId(`earnings-said-${id(list[0]!)}`).textContent).toContain("Not sent: 1 market."));
    expect(screen.getByTestId(`earnings-said-${id(list[0]!)}`).textContent).not.toContain("paid to you already");
  });
  it("one after the other: a read that works between two that do not starts the count again, and the first reason is the one said", async () => {
    const list = [of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n), of(1_000_000n, 0n)];
    unreadable.add(rec(list[0]!)); unreadable.add(rec(list[2]!));
    reads.push(at(list), at(list, (e) => (rec(e) === rec(list[1]!) || rec(e) === rec(list[3]!) ? paid(e) : {})));
    run.mockImplementation(builds);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 2 other markets."));
    expect(built).toEqual([rec(list[1]!), rec(list[3]!)]);
    expect(screen.getByTestId("earnings-said-all").textContent).not.toContain("a plan could not be made");
  });
});
