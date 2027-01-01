// @vitest-environment happy-dom
/** The creator's loss buffer on My markets: what is said at each stage, and that a press sends one plan. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[], took: [] as { min: bigint; dex: unknown }[], unread: 0, args: [] as { amount: bigint; receipt: unknown }[], fail: null as Error | null, asked: [] as (bigint | undefined)[], pool: null as unknown, payout: null as unknown, paidAlready: false }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0] }), poolWithdrawIxs: async (_c: unknown, k: unknown, a: { minPayout: bigint }) => { h.took.push({ min: a.minPayout, dex: (k as { dex: unknown }).dex }); return []; }, poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { if (h.fail) throw h.fail; h.asked.push(a.shares); return []; }, poolCancelIxs: async () => [], readPool: async () => ({ pool: h.pool }), poolDepositIxs: async (_c: unknown, _k: unknown, a: { amount: bigint; receipt: unknown }) => { if (h.fail) throw h.fail; h.args.push(a); return []; } }));
// jsdom has its own Uint8Array, which breaks the search for a program address
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
// the fees that wait in the market, paid out in front of a stake: none, unless a row puts one in h.payout
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), planPayoutFirst: async () => h.payout }));
// how the money is found is my-money.ts's, see earlier-money.test.ts
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async (_c: unknown, _w: unknown, miss: () => void) => { for (let i = 0; i < h.unread; i++) miss(); return h.stakes; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<{ label: string; instructions: unknown[] }>) => { const p = await plan(); h.sent.push(`${p.label} ${p.instructions.length}`); if (h.paidAlready && p.instructions.length) throw new Error("custom program error: 0x38d"); return { signature: "s" }; } }));
import { BufferAdd, BufferPanel, BufferStakes } from "@/components/lean/addons/BufferPanel";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { addProblem, bufferState, bufferWait, planBufferAsk, planBufferTake } from "@/lib/engine/addons/buffer";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key() }) } } } as never;
/** a buffer of `worth` dollars at slot 1000, put in at slot 900 */
const stake = (o: { worth?: bigint; delay?: bigint; cooldownUntil?: bigint; unlock?: bigint; asked?: bigint } = {}): StakeView => {
  const worth = (o.worth ?? 100n) * U, shares = 100n * U;
  return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: o.delay ?? 150n, cooldownSlots: 1_500n, slot: 1_000n, cash: worth, money: worth, pool: { totalShares: shares, dex } }, worth, cooldownUntil: o.cooldownUntil ?? 0n, request: o.unlock === undefined ? null : { shares: o.asked ?? shares, most: worth, unlockSlot: o.unlock } } as never;
};
const show = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.took = []; h.unread = 0; h.sent = []; h.args = []; h.asked = []; h.pool = null; h.fail = null; h.payout = null; h.paidAlready = false; __forgetTypedForTest(); }); afterEach(cleanup);

it("the wait is the longer of the pool's delay and the time a new deposit has to stay", () => {
  expect(bufferWait(stake())).toBe("60 s"); expect(bufferWait(stake({ cooldownUntil: 2_500n }))).toBe("10 min");
  expect(bufferState(stake({ unlock: 1_150n, cooldownUntil: 2_500n }))).toEqual({ at: "waiting", left: "10 min", slots: 1_500n });
  expect(bufferState(stake({ unlock: 1_001n }))).toEqual({ at: "waiting", left: "0 s", slots: 1n }); expect(bufferState(stake({ unlock: 1_000n }))).toEqual({ at: "ready", pays: 100n * U });
});
it("after a loss, what can be taken is what is left, not what was put in", () => { const s = stake({ unlock: 1_000n }); expect(bufferState({ ...s, pool: { ...s.pool, cash: 40n * U, money: 40n * U } } as never)).toEqual({ at: "ready", pays: 40n * U }); });
it("nothing is shown without a buffer in this market", async () => { h.stakes = [{ ...stake(), pool: { ...stake().pool, market: key() } }]; const { container } = show(); await new Promise((r) => setTimeout(r, 30)); expect(container.textContent).toBe(""); });
it("in: what it does, when it can leave; Withdraw opens a box that asks how much, and only its button asks for it", async () => {
  h.stakes = [stake()]; show(); const row = await screen.findByTestId("buffer-row");
  expect(row.textContent).toContain("$100"); expect(row.textContent).toContain("if losses use it up, the market closes. You can withdraw 60 s after you ask."); expect(screen.queryByTestId("buffer-take")).toBeNull();
  fireEvent.click(screen.getByTestId("buffer-ask")); expect(h.sent).toEqual([]); expect(go().disabled).toBe(true); expect(screen.getByTestId("buffer-out-box").textContent).toContain("You have $100.00 in this fund. The money comes 60 s after you ask");
  fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(go()); fireEvent.click(go()); await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toContain("Withdrawal asked.")); expect(h.asked).toEqual([100n * U]); expect(h.sent).toEqual(["ask to withdraw from the insurance fund 0"]);
});
it("waiting: it still pays losses, no taking yet, and it can be kept in", async () => {
  h.stakes = [stake({ unlock: 1_100n })]; show(); expect((await screen.findByTestId("buffer-row")).textContent).toContain("in about 40 s. Until then it still pays losses."); expect(screen.queryByTestId("buffer-take")).toBeNull();
  fireEvent.click(screen.getByTestId("buffer-keep")); await waitFor(() => expect(h.sent).toEqual(["keep staking in the insurance fund 0"]));
});
it("ready: takes it out and closes the empty receipt; a partly asked one stays open", async () => {
  h.stakes = [stake({ unlock: 900n })]; show(); fireEvent.click(await screen.findByTestId("buffer-take")); await waitFor(() => expect(h.sent).toEqual(["withdraw from the insurance fund 2"]));
  h.stakes = [stake({ unlock: 900n, asked: 40n * U })]; expect((await planBufferTake(ctx, { receipt: key(), owner: wallet })).instructions).toHaveLength(1);
});
it("ready after a gain: the button says what it pays, the page what stays behind, and the press takes exactly that", async () => {
  const s = stake({ worth: 103n, unlock: 900n }); h.stakes = [{ ...s, request: { ...s.request!, most: 100n * U } }]; show();
  expect((await screen.findByTestId("buffer-take")).textContent).toBe("Withdraw $100.00"); expect(screen.getByTestId("buffer-gain").textContent).toBe("$3.00 came in after you asked and is not paid with it: withdrawing now leaves that behind. To get it too, keep staking and ask again.");
  fireEvent.click(screen.getByTestId("buffer-take")); await waitFor(() => expect(h.took).toEqual([{ min: 99n * U, dex }]));
});
it("the amount is read again at the press: clearly less than the button said is not taken, and the reason has both numbers", async () => {
  h.stakes = [stake({ worth: 50n, unlock: 900n })]; await expect(planBufferTake(ctx, { receipt: key(), owner: wallet, shown: 100n * U })).rejects.toThrow("your stake pays $50.00 now, not $100.00. Nothing was sent."); expect(h.took).toEqual([]);
  await planBufferTake(ctx, { receipt: key(), owner: wallet, shown: 50_400_000n }); expect(h.took).toHaveLength(1);
});
it("a buffer that cannot be read is said, on the portfolio too", async () => {
  h.unread = 1; render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferStakes ctx={ctx} wallet={wallet} named={() => ({ name: "X", mint: null })} /></SWRConfig>);
  expect((await screen.findByTestId("buffer-stakes-unread")).textContent).toBe("Some of your stakes could not be read. Trying again.");
});
it("a failed press says why and can be pressed again", async () => {
  h.fail = new Error("nothing is held"); h.stakes = [stake()]; show(); fireEvent.click(await screen.findByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(go()); await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).not.toBe("")); expect(h.sent).toEqual([]);
  await waitFor(() => expect((screen.getByTestId("buffer-ask") as HTMLButtonElement).disabled).toBe(false));
});

const go = () => screen.getByTestId("buffer-out-submit") as HTMLButtonElement, out = (v: string) => fireEvent.change(screen.getByTestId("buffer-out-amount"), { target: { value: v } });
it("a part: what stays in is said before the press, only that many shares are asked for, and the row says both afterwards", async () => {
  h.stakes = [stake({ worth: 103n })]; const r = show(); fireEvent.click(await screen.findByTestId("buffer-ask")); out("40"); expect(go().textContent).toBe("Ask for $40.00"); expect(screen.getByTestId("buffer-out-box").textContent).toContain("The other $63.00 stays in");
  fireEvent.click(go()); await waitFor(() => expect(h.asked).toHaveLength(1)); const n = h.asked[0]!; expect((n * 103n) / 100n).toBeGreaterThanOrEqual(40n * U); expect(((n - 1n) * 103n) / 100n).toBeLessThan(40n * U); // the fewest shares that are worth it
  r.unmount(); h.stakes = [stake({ asked: 40n * U, unlock: 1_100n })]; show(); expect((await screen.findByTestId("buffer-row")).textContent).toContain("You asked for $40.00, the other $60.00 stays in.");
});
it("nothing typed, more than there is, or dust: no press, and why", async () => {
  h.stakes = [stake()]; show(); fireEvent.click(await screen.findByTestId("buffer-ask")); expect(go().disabled).toBe(true); expect(screen.queryByTestId("buffer-out-problem")).toBeNull();
  for (const [v, why] of [["100.01", "You have $100.00 here."], ["0.001", "Withdraw at least $0.01."], ["0", "Enter an amount."]] as const) { out(v); expect(go().disabled).toBe(true); expect(screen.getByTestId("buffer-out-problem").textContent).toBe(why); }
  fireEvent.click(screen.getByTestId("buffer-out-close")); expect(screen.queryByTestId("buffer-out-box")).toBeNull(); expect(h.sent).toEqual([]);
});
it("all of it is all of it, also when it gained since the page was read; and what a loss made smaller than the amount is not asked for", async () => {
  const ask = (worth: bigint, amount: bigint, shown: bigint) => { h.stakes = [stake({ worth })]; return planBufferAsk(ctx, { receipt: key(), owner: wallet, amount: amount * U, shown: shown * U }); };
  await ask(104n, 100n, 100n); expect(h.asked).toEqual([100n * U]); await expect(ask(60n, 80n, 100n)).rejects.toThrow("Nothing was sent."); expect(h.asked).toHaveLength(1);
});
it("Deposit stands beside Withdraw: how much, what is there and when it can leave, and it goes into the same receipt", async () => {
  const s = stake(); h.stakes = [s]; render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} balance={500n * U} /></SWRConfig>);
  fireEvent.click(await screen.findByTestId("buffer-deposit")); expect(h.sent).toEqual([]); const b = screen.getByTestId("buffer-in-box"); expect(b.textContent).toContain("You have $100.00 in this fund."); expect(b.textContent).toContain("$500.00 in wallet"); expect(b.textContent).toContain("it pays 60 s after you ask");
  fireEvent.click(screen.getByTestId("buffer-amount-max")); expect((screen.getByTestId("buffer-amount") as HTMLInputElement).value).toBe("500"); typed("20"); expect(submit().textContent).toBe("Deposit $20.00"); fireEvent.click(submit());
  await waitFor(() => expect(h.args).toHaveLength(1)); expect([h.args[0]!.amount, h.args[0]!.receipt]).toEqual([20n * U, s.address]); await waitFor(() => expect(screen.queryByTestId("buffer-in-box")).toBeNull());
});

const box = (balance: bigint | null = 500n * U) => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferAdd ctx={ctx} wallet={wallet} market={market} balance={balance} /></SWRConfig>); const d = screen.getByTestId("buffer-add") as HTMLDetailsElement; d.open = true; fireEvent(d, new Event("toggle")); };
const typed = (v: string) => fireEvent.change(screen.getByTestId("buffer-amount"), { target: { value: v } }), submit = () => screen.getByTestId("buffer-add-submit") as HTMLButtonElement;
it("adding: what is in, the risk and the wait are said before the press, and too little or too much cannot be sent", async () => {
  h.pool = stake({ worth: 250n }).pool; box(); await screen.findByTestId("buffer-amount"); const all = screen.getByTestId("buffer-add").textContent!;
  expect(screen.getByTestId("buffer-total").textContent).toBe("$250.00"); expect(all).toContain("A crash can take all of it."); expect(all).toContain("If losses use it up, the market closes."); expect(all).not.toContain("runs out"); expect(all).toContain("it pays 60 s after you ask, and not before 10 min after you stake."); expect(submit().disabled).toBe(true);
  typed("0.5"); expect(screen.getByTestId("buffer-problem").textContent).toBe("Stake at least $1."); typed("501"); expect(screen.getByTestId("buffer-problem").textContent).toBe("That is more than your wallet has."); expect(submit().disabled).toBe(true);
  typed("20"); fireEvent.click(submit()); fireEvent.click(submit()); await waitFor(() => expect(screen.getByTestId("buffer-add-said").textContent).toBe("$20.00 staked.")); expect(h.args.map((a) => a.amount)).toEqual([20n * U]);
});
it("the Stake button: fees that somebody else paid out in the same seconds do not stop it, the stake goes in alone", async () => {
  h.payout = { label: "pay", signers: [], instructions: [new TransactionInstruction({ programId: key(), keys: [], data: Buffer.from([77]) })] }; h.paidAlready = true; h.pool = stake().pool; box(); await screen.findByTestId("buffer-amount");
  typed("20"); fireEvent.click(submit()); await waitFor(() => expect(screen.getByTestId("buffer-add-said").textContent).toBe("$20.00 staked.")); expect(h.sent).toEqual(["stake in the insurance fund 1", "stake in the insurance fund 0"]);
});
it("the wait counts from the request; the time a deposit has to stay is only said where it is the longer one", async () => {
  h.pool = stake({ delay: 4_500n }).pool; box(); await screen.findByTestId("buffer-amount"); const all = screen.getByTestId("buffer-add").textContent!;
  expect(all).toContain("it pays 30 min after you ask. Until then it still pays losses."); expect(all).not.toContain("after you stake");
});
it("adding again goes into the same receipt and says that the wait starts again; while it is leaving nothing can be added", async () => {
  const s = stake(); h.stakes = [s]; h.pool = s.pool; box(); fireEvent.click(await screen.findByTestId("buffer-deposit")); await screen.findByTestId("buffer-amount"); expect(screen.getByTestId("buffer-add").textContent).toContain("staking more starts that time again for all of it");
  typed("20"); fireEvent.click(submit()); await waitFor(() => expect(h.args).toHaveLength(1)); expect(h.args[0]!.receipt).toBe(s.address); cleanup();
  h.stakes = [stake({ unlock: 5_000n })]; box(); await screen.findByTestId("buffer-row"); expect(screen.queryByTestId("buffer-amount")).toBeNull();
});
it("declined keeps the amount; an unclear answer empties the box, so the same money cannot go in twice", async () => {
  h.pool = stake().pool; h.fail = new Error("declined"); box(); await screen.findByTestId("buffer-amount"); typed("20"); fireEvent.click(submit()); await waitFor(() => expect(screen.getByTestId("buffer-add-said").textContent).not.toBe("")); expect((screen.getByTestId("buffer-amount") as HTMLInputElement).value).toBe("20");
  await waitFor(() => expect(submit().disabled).toBe(false)); h.fail = new Error("the node did not say whether it landed"); fireEvent.click(submit()); await waitFor(() => expect((screen.getByTestId("buffer-amount") as HTMLInputElement).value).toBe("")); expect(submit().disabled).toBe(true);
});
it("a pool that takes nothing says so", () => { expect(addProblem({ ...stake().pool, closed: "the market is resolved" } as never, 5n * U, null)).toBe("This fund takes no new stake now."); expect(addProblem({ ...stake().pool, closed: null } as never, 5n * U, null)).toBeNull(); });
it("portfolio: one entry per market with its name, nothing without money in a buffer", async () => {
  const at = (r = 0) => render(<SWRConfig key={r} value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferStakes ctx={ctx} wallet={wallet} named={() => ({ name: "NEET-PERP", mint: null })} /></SWRConfig>); at(); await new Promise((x) => setTimeout(x, 30)); expect(screen.queryByTestId("buffer-stakes")).toBeNull(); cleanup();
  h.stakes = [stake(), stake()]; at(1); expect((await screen.findByTestId("buffer-stakes")).textContent).toContain("NEET-PERP"); await waitFor(() => expect(screen.getAllByTestId("buffer-row")).toHaveLength(2));
});
it("past its closing date a market takes no new stake, first or more, and what is in still comes out", async () => {
  const at = (over: boolean) => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferAdd ctx={ctx} wallet={wallet} market={market} balance={500n * U} over={over} /></SWRConfig>); const d = screen.getByTestId("buffer-add") as HTMLDetailsElement; d.open = true; fireEvent(d, new Event("toggle")); };
  h.pool = stake().pool; at(false); await screen.findByTestId("buffer-amount"); expect(screen.queryByTestId("buffer-over")).toBeNull(); cleanup();
  at(true); expect((await screen.findByTestId("buffer-over")).textContent).toContain("nothing more can be staked here"); expect(screen.getByTestId("buffer-over").textContent).toContain("Until it is out, the fund still pays losses of positions left open, up to all of it."); await new Promise((r) => setTimeout(r, 30)); expect(screen.queryByTestId("buffer-amount")).toBeNull(); cleanup();
  const s = stake(); h.stakes = [s]; h.pool = s.pool; at(true); expect(await screen.findByTestId("buffer-ask")).toBeTruthy(); expect(screen.queryByTestId("buffer-deposit")).toBeNull(); cleanup();
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferStakes ctx={ctx} wallet={wallet} over={(k) => k === market.toBase58()} /></SWRConfig>); expect(await screen.findByTestId("buffer-ask")).toBeTruthy(); expect(screen.queryByTestId("buffer-deposit")).toBeNull();
});
it("an own stake that could not be read in full: worth nothing is not said to be used up and has no SOL back; worth something says so, and the withdrawal stays", async () => {
  h.stakes = [{ ...stake({ worth: 0n }), unsure: true }]; show(); const row = await screen.findByTestId("buffer-row");
  expect(row.getAttribute("data-state")).toBe("empty"); expect(row.textContent).toContain("—"); expect(row.textContent).toContain("What this stake is worth could not be read. Trying again."); expect(row.textContent).not.toContain("used up"); expect(row.textContent).not.toContain("$0.00"); expect(row.textContent).not.toContain("Get the SOL back"); expect(screen.queryByTestId("buffer-close")).toBeNull(); cleanup();
  h.stakes = [{ ...stake(), unsure: true }]; show(); expect((await screen.findByTestId("buffer-unsure")).textContent).toBe("This could not be read in full just now. Trying again."); expect(screen.getByTestId("buffer-worth").textContent).toContain("$100.00"); expect(screen.getByTestId("buffer-ask").textContent).toBe("Withdraw"); cleanup();
  h.stakes = [stake({ worth: 0n })]; show(); expect((await screen.findByTestId("buffer-row")).textContent).toContain("used up"); expect(screen.getByTestId("buffer-close").textContent).toBe("Get the SOL back"); expect(screen.queryByTestId("buffer-unsure")).toBeNull(); cleanup();
  h.stakes = [stake()]; show(); await screen.findByTestId("buffer-row"); expect(screen.queryByTestId("buffer-unsure")).toBeNull();
});
