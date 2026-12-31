import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { EngineRefusal } from "@/lib/engine/send";

const run = vi.fn(async () => ({ signature: "s" })), together = vi.fn(async () => ({})), step = vi.fn(async () => {});
const reads: Map<string, Earnings>[] = [], k = () => Keypair.generate().publicKey;
/** what `once` the plan of a record names */
const once = new Map<string, ReturnType<typeof k>>();
/** the markets whose plan cannot be made (their read fails), and every market planClaim is asked for */
const unreadable = new Set<string>(), asked: string[] = [];
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async () => (reads.length > 1 ? reads.shift()! : reads[0] ?? new Map()), planClaim: async (_: unknown, a: { record: { toBase58(): string } }) => { const id = a.record.toBase58(); asked.push(id); if (unreadable.has(id)) throw new Error("account read failed"); return { label: "claim your fees", instructions: [], signers: [], once: once.get(id) }; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/lib/engine/addons/context", () => ({ runPlan: (...a: unknown[]) => run(...(a as [])) }));
vi.mock("@/lib/engine/addons/launcher/open", () => ({ canSignTogether: () => true, sendStep: (...a: unknown[]) => step(...(a as [])), signTogether: (...a: unknown[]) => together(...(a as [])) }));

import { EarningsTotal, useClaim } from "@/components/lean/addons/CreatorEarnings";

const of = (): Earnings => ({ market: k(), record: k(), creator: k(), claimable: 2_000_000n, claimed: 0n, shareBps: 6_800n, liquidityBps: 0n, intoLiquidity: 0n, liquidityWaits: 0n, bufferBps: 1_200n });
const ME = k();
function Page({ list }: { list: Earnings[] }) {
  const c = useClaim({} as never, ME, async () => {});
  return <EarningsTotal list={list} c={c} />;
}
const press = () => { const list = [of(), of()]; reads.push(new Map(list.map((e) => [e.market.toBase58(), e]))); return list; };
beforeEach(() => { cleanup(); run.mockReset(); run.mockImplementation(async () => ({ signature: "s" })); together.mockClear(); step.mockClear(); reads.length = 0; once.clear(); unreadable.clear(); asked.length = 0; });
/** the accounts the plans signed together make, in order */
const signedTogether = () => (together.mock.calls[0] as unknown as [unknown, { once?: unknown }[]])[1]!.map((p) => p.once);
/** a record for each market, each one making an account of its own */
const distinct = (list: Earnings[]) => list.map((e) => { const a = k(); once.set(e.record.toBase58(), a); return a; });
/** the same markets, where `paid` are paid out */
const paidOn = (list: Earnings[], paid: Earnings[]) => new Map(list.map((e) => [e.market.toBase58(), paid.includes(e) ? { ...e, claimable: 0n, claimed: e.claimable } : e] as const));
const all = (list: Earnings[]) => new Map(list.map((e) => [e.market.toBase58(), e] as const));

describe("Claim all", () => {
  it("two plans that make the same account are not signed together: each is planned again after the one before", async () => {
    const list = press(), account = k(); for (const e of list) once.set(e.record.toBase58(), account);
    const at: number[] = []; run.mockImplementation(async () => { at.push(Date.now()); return { signature: "s" }; });
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2), { timeout: 5_000 }); expect(together).not.toHaveBeenCalled();
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(1_150); // the app's RPC repeats an answer for a second
  });
  it("a claim that was confirmed is not denied when a later one is refused and the reads do not show the first yet", async () => {
    const list = press(), account = k(); for (const e of list) once.set(e.record.toBase58(), account);
    run.mockImplementationOnce(async () => ({ signature: "s" })).mockImplementationOnce(async () => { throw new EngineRefusal(908, "badDestination", "claim your fees"); });
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(document.body.textContent).toContain("1 claim went through"), { timeout: 10_000 }); expect(document.body.textContent).not.toContain("No money moved");
  }, 15_000);
  it("plans that make different accounts, or none, are signed together as before", async () => {
    const list = press(); once.set(list[0]!.record.toBase58(), k()); once.set(list[1]!.record.toBase58(), k());
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(step).toHaveBeenCalledTimes(2)); expect(together).toHaveBeenCalledTimes(1); expect(run).not.toHaveBeenCalled();
  });
  it("together: a market that cannot be read is not sent; the others are, and the page says how many were not sent", async () => {
    const list = [of(), of(), of()], accounts = distinct(list);
    unreadable.add(list[1]!.record.toBase58());
    reads.push(all(list), paidOn(list, [list[0]!, list[2]!]));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 1 other market."));
    expect(together).toHaveBeenCalledTimes(1); expect(signedTogether()).toEqual([accounts[0], accounts[2]]); expect(step).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("earnings-said-all").textContent).toContain("$4.00 arrived.");
  });
  it("together: when the first of two cannot be read, the second is sent", async () => {
    const list = [of(), of()], accounts = distinct(list);
    unreadable.add(list[0]!.record.toBase58());
    reads.push(all(list), paidOn(list, [list[1]!]));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("$2.00 arrived."));
    expect(signedTogether()).toEqual([accounts[1]]); expect(step).toHaveBeenCalledTimes(1);
  });
  it("together: when all cannot be read, nothing is signed, at most two markets are asked, and all are said not sent", async () => {
    const list = [of(), of(), of(), of()];
    for (const e of list) unreadable.add(e.record.toBase58());
    reads.push(all(list));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 4 markets."));
    expect(together).not.toHaveBeenCalled(); expect(step).not.toHaveBeenCalled(); expect(asked).toHaveLength(2);
  });
  it("together: a market that cannot be read, and the read after it leaves it out: it is said not sent, not passed over", async () => {
    const list = [of(), of(), of()]; distinct(list);
    unreadable.add(list[1]!.record.toBase58());
    const after = paidOn(list, [list[0]!, list[2]!]); after.delete(list[1]!.market.toBase58());
    reads.push(all(list), after);
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("$4.00 arrived."));
    expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 1 other market.");
  });
  it("together: a read that works between two that do not starts the count again", async () => {
    const list = [of(), of(), of(), of()], accounts = distinct(list);
    unreadable.add(list[0]!.record.toBase58()); unreadable.add(list[2]!.record.toBase58());
    reads.push(all(list), paidOn(list, [list[1]!, list[3]!]));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 2 other markets."));
    expect(signedTogether()).toEqual([accounts[1], accounts[3]]);
  });
  it("plans that make the same account, and a market that cannot be read: that one is not asked again", async () => {
    const list = [of(), of(), of()], account = k(); for (const e of list) once.set(e.record.toBase58(), account);
    unreadable.add(list[2]!.record.toBase58());
    reads.push(all(list), paidOn(list, [list[0]!, list[1]!]));
    render(<Page list={list} />); fireEvent.click(screen.getByTestId("earnings-claim-all"));
    await waitFor(() => expect(screen.getByTestId("earnings-said-all").textContent).toContain("Not sent: 1 other market."), { timeout: 8_000 });
    expect(run).toHaveBeenCalledTimes(2); expect(together).not.toHaveBeenCalled();
  }, 12_000);
});
