// @vitest-environment happy-dom
/** Leaving a loss buffer when the waiting fees cannot be paid out: one question for each way out, counted in presses of the real panel. The chain's answers are made by hand. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[][], waiting: null as unknown, payout: null as unknown, reads: 0, partAfter: 0, payoutRefused: false, walletClosed: 0, steps: [] as string[] }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0], read: { account: () => null } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [], poolCloseIxs: async () => [], poolDepositIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async (_c: unknown, _m: unknown, _i: unknown, _a: unknown, part: boolean) => { if (part && h.partAfter) { await new Promise((r) => setTimeout(r, h.partAfter)); return h.waiting; } return part ? h.waiting : { ...(h.waiting as object), toBuffer: null }; }, planPayoutFirst: async (_c: unknown, _a: unknown, stays?: () => void) => { h.reads++; if (h.payout === "silent") return new Promise(() => {}); if (h.payout === "none") { stays?.(); return null; } if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => [...h.stakes] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/kit/toast", () => ({ orderToast: () => ({ sign: (t: string) => h.steps.push(t), done: (t: string) => h.steps.push(t), fail: (t: string) => h.steps.push(t) }) }));
/** a send: refused before the wallet when the chain says no to the payout; `walletClosed`: so many times the window is closed without a signature */
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (d: { onStatus?: (m: string) => void; wallet?: { signTransaction?: (x: unknown) => Promise<unknown> } }, label: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => {
  const p = await plan(), what = p.instructions.map((ix) => (ix.programId.equals(payer) ? "payout" : "step"));
  if (h.payoutRefused && what.includes("payout")) throw new Error("custom program error: 0x38e");
  d.onStatus?.(label); await d.wallet?.signTransaction?.({});
  if (h.walletClosed) { h.walletClosed--; throw new Error("User rejected the request."); }
  h.sent.push(what); return { signature: "s" };
} }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { FeesStayFirst, planBufferTake } from "@/lib/engine/addons/buffer";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { FEE_ACCOUNT_SILENT } from "@/lib/engine/addons/launcher/fee-account";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), U = 1_000_000n, CENT = 10_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const locking = { ...(ctx as object), dep: { openingStake: { program: key() }, risk: { program: key() } } } as never;
const front = () => ({ label: "claim your fees", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: [], data: Buffer.from([2]) })] });
const address = key(), poolAt = key();
type Way = { name: string; locked: boolean; take: boolean };
const WAYS: Way[] = [{ name: "ask", locked: false, take: false }, { name: "take", locked: false, take: true }, { name: "opening stake, ask", locked: true, take: false }, { name: "opening stake, take", locked: true, take: true }];
/** 100 shares of `total`, all the wallet's receipt. A take was asked for when the stake could pay far more (`most`), so that the request's limit leaves room for the fees */
const stake = (w: Way, money: bigint, o: { most?: bigint; total?: bigint } = {}): StakeView => {
  const shares = 100n * U, total = o.total ?? shares;
  return { address, receipt: { shares }, ...(w.locked ? { lock: { at: "free", end: null, amount: 100n * U } } : {}), pool: { address: poolAt, market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: money, money, pool: { totalShares: total, dex }, closed: null }, worth: (shares * money) / total, cooldownUntil: 0n, request: w.take ? { shares, most: o.most ?? 100_000n * U, unlockSlot: 900n } : null } as never;
};
const waits = (fees: bigint, toBuffer: bigint | null = fees, resolved = false) => { h.waiting = { resolved, settled: resolved, fees, toBuffer, atMost: toBuffer }; };
const show = (w: Way) => render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={w.locked ? locking : ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.stakes = []; h.sent = []; h.waiting = null; h.payout = new Error(FEE_ACCOUNT_SILENT); h.reads = 0; h.partAfter = 0; h.payoutRefused = false; h.walletClosed = 0; h.steps = []; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const enabled = async (id: string) => { const b = await screen.findByTestId(id); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false), { timeout: 3_000 }); return b; };
const pressId = (w: Way) => (w.take ? "buffer-take" : w.locked ? "buffer-ask" : "buffer-out-submit");
/** one press of the way out, as a person does it: for a part-free ask the box is opened and Max pressed, again when what it holds is more than is there now */
async function press(w: Way) {
  if (!w.take && !w.locked) {
    if (!screen.queryByTestId("buffer-out-box")) fireEvent.click(await enabled("buffer-ask"));
    fireEvent.click(await screen.findByTestId("buffer-out-max"));
  }
  fireEvent.click(await enabled(pressId(w)));
  await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toBeTruthy(), { timeout: 3_000 });
}
const GIVE_UP = 12;
/** presses until the step is sent; `between`: what the market does before each press after the first */
async function presses(w: Way, between?: (n: number) => void) {
  for (let n = 1; n <= GIVE_UP; n++) {
    if (n > 1 && between) { between(n); await act(async () => { await forget(() => true); }); }
    await press(w);
    if (h.sent.length) return n;
  }
  return Infinity;
}
/** `grow`: 5 cents more of fees wait before each further press (inside the limit of one yes); `lose`: the fund is a cent smaller */
const busy = (w: Way, grow = true, lose = true) => { let fees = 2n * CENT, money = 100n * U; h.stakes = [stake(w, money)]; waits(fees); return () => { if (grow) fees += 5n * CENT; if (lose) money -= CENT; h.stakes = [stake(w, money)]; waits(fees); }; };

const MARKETS = [["fees grow by 5 cents", true, false], ["the fund loses a cent", false, true], ["both", true, true]] as const;
it.each(WAYS.flatMap((w) => MARKETS.map(([what, grow, lose]) => [w.name, what, w, grow, lose] as const)))("%s, %s between presses: out at the second press", async (_, __, w, grow, lose) => {
  const next = busy(w, grow, lose); show(w);
  expect(await presses(w, next)).toBe(2);
});
it.each(WAYS)("$name: fees that grow past the limit between every two presses are asked about twice, the third question covers twice what waits: from 2 cents by 20 cents, out at the 4th press", async (w) => {
  let fees = 2n * CENT; h.stakes = [stake(w, 100n * U)]; waits(fees); show(w);
  expect(await presses(w, () => { fees += 20n * CENT; waits(fees); })).toBe(4); expect(h.sent.length).toBeGreaterThan(0);
}, 30_000);
it.each([[500n * U, 9n], [5n * U, 9n]] as const)("take: fees of %s grow by %s%% between presses: out at the second press", async (first, percent) => {
  const w = WAYS[1]!; let fees = first; h.stakes = [stake(w, 100n * U)]; waits(fees); show(w);
  expect(await presses(w, () => { fees += (fees * percent) / 100n; waits(fees); })).toBe(2);
});
it.each([["the account is not read", new Error(FEE_ACCOUNT_SILENT), false], ["the node refuses for rate", new Error("429 Too Many Requests"), false], ["no account can take the part", "none", false], ["the chain refuses the payout", "built", true]] as const)("take, the payout never possible (%s): the first press asks, the second goes", async (_, payout, refused) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = payout === "built" ? front() : payout; h.payoutRefused = refused; show(w);
  expect(await presses(w)).toBe(2); expect(h.sent).toEqual([["step", "step"]]);
});
it("nobody leaves fees unsaid: asked with the sum of then before the wallet, and told the sum of now before it opens and after", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(2n * CENT); show(w);
  await press(w);
  expect(h.sent).toEqual([]); expect(screen.getByTestId("buffer-said").textContent).toContain("$0.02 of fees wait");
  expect(screen.getByTestId("buffer-said").textContent).toContain("if more than $0.12 waits by then, you are asked again");
  waits(12n * CENT); h.steps = []; await press(w);
  expect(h.steps.find((s) => s.includes("Waiting for your wallet"))).toContain("$0.12");
  expect(screen.getByTestId("buffer-said").textContent).toContain("$0.12");
});
it.each(WAYS)("$name: a wallet that is closed does not use the yes up", async (w) => {
  const next = busy(w); show(w);
  await press(w); h.walletClosed = 1; next(); await act(async () => { await forget(() => true); });
  await press(w); expect(h.sent).toEqual([]);
  next(); await act(async () => { await forget(() => true); });
  await press(w); expect(h.sent.length).toBe(1);
});
it("the yes lasts 2 minutes from the question, also after a closed wallet", async () => {
  const w = WAYS[1]!, now = vi.spyOn(Date, "now"), from = 1_800_000_000_000; now.mockReturnValue(from);
  h.stakes = [stake(w, 100n * U)]; waits(5n * U); show(w);
  await press(w); h.walletClosed = 1; await press(w);
  now.mockReturnValue(from + 120_001); await press(w); expect(h.sent).toEqual([]);
  expect(screen.getByTestId("buffer-said").textContent).toContain("Press again within 2 minutes"); now.mockRestore();
});
it("a yes for one way out is not a yes for another", async () => {
  const w = WAYS[0]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); show(w);
  await press(w);
  const t = WAYS[1]!; h.stakes = [stake(t, 100n * U)]; await act(async () => { await forget(() => true); });
  await press(t); expect(h.sent).toEqual([]);
});
/** a press with a node that never answers about the payout: how long until the page says something */
async function waited(w: Way) {
  const b = await enabled(pressId(w)); vi.useFakeTimers(); fireEvent.click(b);
  let ms = 0;
  while (ms < 30_000 && !screen.queryByTestId("buffer-said")) { await act(async () => { await vi.advanceTimersByTimeAsync(500); }); ms += 500; }
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); vi.useRealTimers();
  return ms;
}
it("a silent node: every press waits for the payout in full, also after the yes and behind a closed wallet", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = "silent"; show(w);
  expect(await waited(w)).toBe(12_000); expect(h.sent).toEqual([]);
  h.walletClosed = 1; expect(await waited(w)).toBe(12_000);
  expect(await waited(w)).toBe(12_000); expect(h.sent).toEqual([["step", "step"]]); expect(h.reads).toBe(3);
});
it("after a silent node, a payout that answers in 5 s after the yes still goes in front", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = "silent"; show(w);
  await waited(w);
  const b = await enabled(pressId(w)); vi.useFakeTimers(); h.payout = new Promise((r) => setTimeout(() => r(front()), 5_000)); fireEvent.click(b);
  for (let i = 0; i < 20; i++) await act(async () => { await vi.advanceTimersByTimeAsync(500); }); vi.useRealTimers();
  expect(h.sent).toEqual([["payout", "step", "step", "step"]]);
});
it("after a silent node, a payout that answers quickly at the second press still goes in front", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = "silent"; show(w);
  await waited(w); h.payout = front(); await press(w);
  expect(h.sent).toEqual([["payout", "step", "step", "step"]]);
});
// what one yes covers: the fees that wait in the market, up to what waited at the question and 10 % more, 10 cents at least (the limit the site had before)
const said = () => screen.getByTestId("buffer-said").textContent!;
const change = async (then: () => void) => { then(); await act(async () => { await forget(() => true); }); };
const JUMPS = [[2n * CENT, 500n * U, "$0.02", "$500.00"], [U, 5_000n * U, "$1.00", "$5,000.00"]] as const;
it.each(WAYS.flatMap((w) => JUMPS.map(([first, then, a, b]) => [w.name, a, b, w, first, then] as const)))("%s: told of %s, then %s waits: asked again with the new sum, and the press after goes", async (_, a, b, w, first, then) => {
  h.stakes = [stake(w, 100n * U)]; waits(first); show(w);
  await press(w); expect(said()).toContain(`Up to ${a} of them would be yours`);
  await change(() => waits(then)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain(`Up to ${b} of them would be yours`);
  await press(w); expect(h.sent.length).toBe(1);
});
it.each([[2n * CENT, 12n * CENT, 1], [2n * CENT, 12n * CENT + 1n, 0], [U, 110n * CENT, 1], [U, 110n * CENT + 1n, 0], [5n * U, 550n * CENT, 1], [5n * U, 550n * CENT + 1n, 0], [100n * U, 110n * U, 1], [100n * U, 110_000_001n, 0]] as const)("told when %s waits, %s at the next press: sent %i times", async (first, then, sent) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(first); show(w);
  await press(w); await change(() => waits(then)); await press(w);
  expect(h.sent.length).toBe(sent);
});
it("the question names the sum above which it is asked again", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(2n * CENT); show(w);
  await press(w); expect(said()).toContain("if more than $0.12 waits by then, you are asked again");
});
it("the new question's yes is counted from the new sum", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(U); show(w);
  await press(w); await change(() => waits(500n * U)); await press(w); expect(said()).toContain("if more than $550.00 waits by then");
  await change(() => waits(551n * U)); await press(w); expect(h.sent).toEqual([]);
  await change(() => waits(600n * U)); await press(w); expect(h.sent.length).toBe(1);
});
it.each([[2n * U, 220n * CENT, 1], [2n * U, 50n * U, 0]] as const)("a leaver with a hundredth of the fund is asked by the same sum as a sole one: told at %s, then %s waits: sent %i times", async (first, then, sent) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 10_000n * U, { total: 10_000n * U })]; waits(first); show(w);
  await press(w); expect(said()).toContain("Up to $0.02 of them would be yours");
  await change(() => waits(then)); await press(w); expect(h.sent.length).toBe(sent);
});
it("the question names the leaver's part: only what the insurance fund would get of the fees", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(U, 30n * CENT); show(w);
  await press(w); expect(said()).toContain("Up to $0.30 of them");
});
it.each([[100n * U, 16n * U], [5_000n * U, 800n * U]] as const)("%s waits, the fund's part not read at the next press: no second question", async (fees, part) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 10_000n * U)]; waits(fees, part); show(w);
  await press(w); await change(() => waits(fees, null)); await press(w); expect(h.sent.length).toBe(1);
});
it("a take whose payout was fixed when it was asked for: none of the fees are theirs, and more of them waiting is still asked again", async () => {
  const w = WAYS[1]!, fixed = stake(w, 100n * U, { most: 100n * U }); h.stakes = [fixed]; waits(U); show(w);
  await press(w); expect(said()).toContain("None of them would be paid to you with this.");
  await change(() => waits(5_000n * U)); await press(w); expect(h.sent).toEqual([]);
});
it("the same take in a market that is settled: nothing fixes it, so it is asked again", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U, { most: 100n * U })]; waits(U, U, true); show(w);
  await press(w); await change(() => waits(5_000n * U, 5_000n * U, true)); await press(w); expect(h.sent).toEqual([]);
});
it.each([[550n * CENT, 1], [50n * U, 0]] as const)("one dollar asked of a hundred, told when five wait, then %s: sent %i times", async (then, sent) => {
  h.stakes = [stake(WAYS[0]!, 100n * U)]; waits(5n * U); show(WAYS[0]!);
  fireEvent.click(await enabled("buffer-ask"));
  const ask = async () => { fireEvent.click(await enabled("buffer-out-submit")); await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toBeTruthy()); };
  fireEvent.change(screen.getByTestId("buffer-out-amount"), { target: { value: "1" } });
  await ask(); expect(said()).toContain("Up to $0.05 of them"); await change(() => waits(then)); await ask();
  expect(h.sent.length).toBe(sent);
});
it.each(["refused by the chain", "too long to go with the step, and refused"])("the payout %s, and more waits at the next press: asked again", async (how) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(U); h.payoutRefused = true;
  h.payout = how === "refused by the chain" ? front() : { ...front(), instructions: [new TransactionInstruction({ programId: payer, keys: Array.from({ length: 34 }, () => ({ pubkey: key(), isSigner: false, isWritable: true })), data: Buffer.from([2]) })] };
  show(w); await press(w); await change(() => waits(5_000n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $5,000.00 of them");
});
it("a closed wallet keeps the yes, not a larger one", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(U); show(w);
  await press(w); h.walletClosed = 1; await press(w); await change(() => waits(5_000n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $5,000.00 of them");
});
it("a silent node, asked again for a larger sum: the payout is waited for in full each time", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(U); h.payout = "silent"; show(w);
  expect(await waited(w)).toBe(12_000); await change(() => waits(5_000n * U));
  expect(await waited(w)).toBe(12_000); expect(h.sent).toEqual([]);
  expect(await waited(w)).toBe(12_000); expect(h.sent.length).toBe(1);
});
it.each([429n, 503n, 1_429n, 32_429n])("a question that names $%s is shown as it is written", (n) => {
  const e = new FeesStayFirst(n * U, n * U);
  expect(friendlyRpcError(e)).toBe(e.message);
});
it("a slow read of the fund's part does not shorten the next press's wait for the payout", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = new Error("429 Too Many Requests"); h.partAfter = 9_000; show(w);
  expect(await waited(w)).toBe(8_000); h.partAfter = 0; h.payout = "silent";
  expect(await waited(w)).toBe(12_000);
});
