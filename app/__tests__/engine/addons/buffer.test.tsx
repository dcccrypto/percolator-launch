/** The creator's loss buffer on My markets: what is said at each stage, and that a press sends one plan. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[], args: [] as { amount: bigint; receipt: unknown }[], fail: null as Error | null, pool: null as unknown }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), findStakes: async () => h.stakes, poolRequestIxs: async () => { if (h.fail) throw h.fail; return []; }, poolCancelIxs: async () => [], readPool: async () => ({ pool: h.pool }), poolDepositIxs: async (_c: unknown, _k: unknown, a: { amount: bigint; receipt: unknown }) => { if (h.fail) throw h.fail; h.args.push(a); return []; }, poolWithdrawIxs: async () => [] }));
// jsdom has its own Uint8Array, which breaks the search for a program address
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<{ label: string; instructions: unknown[] }>) => { const p = await plan(); h.sent.push(`${p.label} ${p.instructions.length}`); return { signature: "s" }; } }));
import { BufferAdd, BufferPanel, BufferStakes } from "@/components/lean/addons/BufferPanel";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { addProblem, bufferState, bufferWait, planBufferTake } from "@/lib/engine/addons/buffer";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n;
const ctx = { conn: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key(), quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key() }) } } } as never;
/** a buffer of `worth` dollars at slot 1000, put in at slot 900 */
const stake = (o: { worth?: bigint; delay?: bigint; cooldownUntil?: bigint; unlock?: bigint; asked?: bigint } = {}): StakeView => {
  const worth = (o.worth ?? 100n) * U, shares = 100n * U;
  return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: o.delay ?? 150n, cooldownSlots: 1_500n, slot: 1_000n, cash: worth, money: worth, pool: { totalShares: shares } }, worth, cooldownUntil: o.cooldownUntil ?? 0n, request: o.unlock === undefined ? null : { shares: o.asked ?? shares, most: worth, unlockSlot: o.unlock } } as never;
};
const show = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.sent = []; h.args = []; h.pool = null; h.fail = null; __forgetTypedForTest(); }); afterEach(cleanup);

it("the wait is the longer of the pool's delay and the time a new deposit has to stay", () => {
  expect(bufferWait(stake())).toBe("60 s"); expect(bufferWait(stake({ cooldownUntil: 2_500n }))).toBe("10 min");
  expect(bufferState(stake({ unlock: 1_150n, cooldownUntil: 2_500n }))).toEqual({ at: "waiting", left: "10 min" });
  expect(bufferState(stake({ unlock: 1_001n }))).toEqual({ at: "waiting", left: "0 s" }); expect(bufferState(stake({ unlock: 1_000n }))).toEqual({ at: "ready", pays: 100n * U });
});
it("after a loss, what can be taken is what is left, not what was put in", () => { const s = stake({ unlock: 1_000n }); expect(bufferState({ ...s, pool: { ...s.pool, cash: 40n * U } } as never)).toEqual({ at: "ready", pays: 40n * U }); });
it("nothing is shown without a buffer in this market", async () => { h.stakes = [{ ...stake(), pool: { ...stake().pool, market: key() } }]; const { container } = show(); await new Promise((r) => setTimeout(r, 30)); expect(container.textContent).toBe(""); });
it("in: what it does, when it can leave, and one press asks for it back", async () => {
  h.stakes = [stake()]; show(); const row = await screen.findByTestId("buffer-row");
  expect(row.textContent).toContain("$100"); expect(row.textContent).toContain("Without it the market closes at its first such loss. It can leave 60 s after you ask."); expect(screen.queryByTestId("buffer-take")).toBeNull();
  fireEvent.click(screen.getByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-ask")); await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toContain("Asked.")); expect(h.sent).toEqual(["ask for the loss buffer back 0"]);
});
it("waiting: it still pays losses, no taking yet, and it can be kept in", async () => {
  h.stakes = [stake({ unlock: 1_100n })]; show(); expect((await screen.findByTestId("buffer-row")).textContent).toContain("in about 40 s. Until then it still pays losses."); expect(screen.queryByTestId("buffer-take")).toBeNull();
  fireEvent.click(screen.getByTestId("buffer-keep")); await waitFor(() => expect(h.sent).toEqual(["keep the loss buffer in 0"]));
});
it("ready: takes it out and closes the empty receipt; a partly asked one stays open", async () => {
  h.stakes = [stake({ unlock: 900n })]; show(); fireEvent.click(await screen.findByTestId("buffer-take")); await waitFor(() => expect(h.sent).toEqual(["take the loss buffer out 2"]));
  expect((await planBufferTake(ctx, { receipt: key(), owner: wallet, all: false })).instructions).toHaveLength(1);
});
it("a failed press says why and can be pressed again", async () => {
  h.fail = new Error("nothing is held"); h.stakes = [stake()]; show(); fireEvent.click(await screen.findByTestId("buffer-ask")); await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).not.toBe("")); expect(h.sent).toEqual([]);
  await waitFor(() => expect((screen.getByTestId("buffer-ask") as HTMLButtonElement).disabled).toBe(false));
});

const box = (balance: bigint | null = 500n * U) => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferAdd ctx={ctx} wallet={wallet} market={market} balance={balance} /></SWRConfig>); const d = screen.getByTestId("buffer-add") as HTMLDetailsElement; d.open = true; fireEvent(d, new Event("toggle")); };
const typed = (v: string) => fireEvent.change(screen.getByTestId("buffer-amount"), { target: { value: v } }), submit = () => screen.getByTestId("buffer-add-submit") as HTMLButtonElement;
it("adding: what is in, the risk and the wait are said before the press, and too little or too much cannot be sent", async () => {
  h.pool = stake({ worth: 250n }).pool; box(); await screen.findByTestId("buffer-amount"); const all = screen.getByTestId("buffer-add").textContent!;
  expect(screen.getByTestId("buffer-total").textContent).toBe("$250.00"); expect(all).toContain("A crash can take all of it."); expect(all).toContain("The earliest it can leave is 10 min after you put it in."); expect(submit().disabled).toBe(true);
  typed("0.5"); expect(screen.getByTestId("buffer-problem").textContent).toBe("Add at least $1."); typed("501"); expect(screen.getByTestId("buffer-problem").textContent).toBe("That is more than your wallet has."); expect(submit().disabled).toBe(true);
  typed("20"); fireEvent.click(submit()); fireEvent.click(submit()); await waitFor(() => expect(screen.getByTestId("buffer-add-said").textContent).toBe("$20.00 added.")); expect(h.args.map((a) => a.amount)).toEqual([20n * U]);
});
it("adding again goes into the same receipt and says that the wait starts again; while it is leaving nothing can be added", async () => {
  const s = stake(); h.stakes = [s]; h.pool = s.pool; box(); await screen.findByTestId("buffer-amount"); expect(screen.getByTestId("buffer-add").textContent).toContain("adding more starts that time again for all of it");
  typed("20"); fireEvent.click(submit()); await waitFor(() => expect(h.args).toHaveLength(1)); expect(h.args[0]!.receipt).toBe(s.address); cleanup();
  h.stakes = [stake({ unlock: 5_000n })]; box(); await screen.findByTestId("buffer-row"); expect(screen.queryByTestId("buffer-amount")).toBeNull();
});
it("declined keeps the amount; an unclear answer empties the box, so the same money cannot go in twice", async () => {
  h.pool = stake().pool; h.fail = new Error("declined"); box(); await screen.findByTestId("buffer-amount"); typed("20"); fireEvent.click(submit()); await waitFor(() => expect(screen.getByTestId("buffer-add-said").textContent).not.toBe("")); expect((screen.getByTestId("buffer-amount") as HTMLInputElement).value).toBe("20");
  await waitFor(() => expect(submit().disabled).toBe(false)); h.fail = new Error("the node did not say whether it landed"); fireEvent.click(submit()); await waitFor(() => expect((screen.getByTestId("buffer-amount") as HTMLInputElement).value).toBe("")); expect(submit().disabled).toBe(true);
});
it("a pool that takes nothing says so", () => { expect(addProblem({ ...stake().pool, closed: "the market is resolved" } as never, 5n * U, null)).toBe("Nothing can be added to this buffer now."); expect(addProblem({ ...stake().pool, closed: null } as never, 5n * U, null)).toBeNull(); });
it("portfolio: one entry per market with its name, nothing without money in a buffer", async () => {
  const at = (r = 0) => render(<SWRConfig key={r} value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferStakes ctx={ctx} wallet={wallet} nameOf={() => "NEET-PERP"} /></SWRConfig>); at(); await new Promise((x) => setTimeout(x, 30)); expect(screen.queryByTestId("buffer-stakes")).toBeNull(); cleanup();
  h.stakes = [stake(), stake()]; at(1); expect((await screen.findByTestId("buffer-stakes")).textContent).toContain("NEET-PERP: your money in the loss buffer"); await waitFor(() => expect(screen.getAllByTestId("buffer-row")).toHaveLength(2));
});
