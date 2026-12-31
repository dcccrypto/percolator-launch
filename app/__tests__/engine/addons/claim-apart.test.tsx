import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { EngineRefusal } from "@/lib/engine/send";

const run = vi.fn(async () => ({ signature: "s" })), together = vi.fn(async () => ({})), step = vi.fn(async () => {});
const reads: Map<string, Earnings>[] = [], k = () => Keypair.generate().publicKey;
/** what `once` the plan of a record names */
const once = new Map<string, ReturnType<typeof k>>();
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async () => (reads.length > 1 ? reads.shift()! : reads[0] ?? new Map()), planClaim: async (_: unknown, a: { record: { toBase58(): string } }) => ({ label: "claim your fees", instructions: [], signers: [], once: once.get(a.record.toBase58()) }) }));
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
beforeEach(() => { cleanup(); run.mockReset(); run.mockImplementation(async () => ({ signature: "s" })); together.mockClear(); step.mockClear(); reads.length = 0; once.clear(); });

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
});
