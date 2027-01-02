// @vitest-environment happy-dom
/** Leaving the insurance fund while fees wait: for which changes of the market between two presses the question is put again. Presses of the real panel; the chain's answers are made by hand. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stake: null as unknown, sent: [] as string[][], waiting: null as unknown, payout: null as unknown, walletClosed: 0 }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stake, read: { account: () => null } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => h.waiting, planPayoutFirst: async () => { if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => [h.stake] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/kit/toast", () => ({ orderToast: () => ({ sign: () => {}, done: () => {}, fail: () => {} }) }));
/** a send: the chain refuses every payout before the wallet opens; `walletClosed`: so many times the window is closed without a signature */
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (d: { wallet?: { signTransaction?: (x: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => {
  const what = (await plan()).instructions.map((ix) => (ix.programId.equals(payer) ? "payout" : "step"));
  if (what.includes("payout")) throw new Error("custom program error: 0x38e");
  await d.wallet?.signTransaction?.({});
  if (h.walletClosed) { h.walletClosed--; throw new Error("User rejected the request."); }
  h.sent.push(what); return { signature: "s" };
} }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), address = key(), poolAt = key(), U = 1_000_000n, CENT = 10_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never, locking = { ...(ctx as object), dep: { openingStake: { program: key() }, risk: { program: key() } } } as never;
type Way = { name: string; locked: boolean; take: boolean };
const WAYS: Way[] = [{ name: "ask", locked: false, take: false }, { name: "take", locked: false, take: true }, { name: "opening stake, ask", locked: true, take: false }, { name: "opening stake, take", locked: true, take: true }], TAKE = WAYS[1]!, TAKES = WAYS.filter((w) => w.take);
/** 100 shares, all the wallet's, in a fund of `total` shares with `money`; a take was asked for when it could pay `most` */
const stake = (w: Way, money: bigint, most: bigint, total = 100n * U) => {
  const shares = 100n * U;
  h.stake = { address, receipt: { shares }, ...(w.locked ? { lock: { at: "free", end: null, amount: 100n * U } } : {}), pool: { address: poolAt, market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: money, money, pool: { totalShares: total, dex }, closed: null }, worth: (shares * money) / total, cooldownUntil: 0n, request: w.take ? { shares, most, unlockSlot: 900n } : null };
};
/** `part`: what of the fees the market's record gives the insurance fund; null: not read */
const waits = (fees: bigint, part: bigint | null, settled = false) => { h.waiting = { resolved: settled, settled, fees, toBuffer: part, atMost: part }; };
const show = (w: Way = TAKE) => render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={w.locked ? locking : ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.sent = []; h.payout = new Error("429 Too Many Requests"); h.walletClosed = 0; });
afterEach(cleanup);
const enabled = async (id: string) => { const b = await screen.findByTestId(id); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false), { timeout: 3_000 }); return b; };
const said = () => screen.getByTestId("buffer-said").textContent!;
async function press(w: Way) {
  if (!w.take && !w.locked) { if (!screen.queryByTestId("buffer-out-box")) fireEvent.click(await enabled("buffer-ask")); fireEvent.click(await screen.findByTestId("buffer-out-max")); }
  fireEvent.click(await enabled(w.take ? "buffer-take" : w.locked ? "buffer-ask" : "buffer-out-submit"));
  await waitFor(() => expect(said()).toBeTruthy(), { timeout: 3_000 });
}
const change = async (then: () => void) => { then(); await act(async () => { await forget(() => true); }); };

const SUMS = [["$50, then $30", 50n * U, 30n * U, 500n * U, 80n * U, "$20.00"], ["$5,000, then $100", 5_000n * U, 100n * U, 40_000n * U, 6_400n * U, "$4,900.00"]] as const;
const HOW = [["cannot be read", false], ["is refused by the chain", true]] as const;
it.each(TAKES.flatMap((w) => SUMS.flatMap(([what, ...s]) => HOW.map(([how, built]) => [w.name, what, how, w, built, s] as const))))("%s, the fund holds %s, the payout %s: the question is put again with the new part, and the press after goes", async (_, __, ___, w, built, [most, then, fees, part, yours]) => {
  if (built) h.payout = { label: "claim", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: [], data: Buffer.from([2]) })] };
  stake(w, most, most); waits(fees, part); show(w);
  await press(w); expect(said()).toContain("None of them would be paid to you with this.");
  await change(() => stake(w, then, most)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain(`Up to ${yours} of them would be yours`);
  await press(w); expect(h.sent).toEqual([["step", "step"]]);
});
it("a part was named, and the fund holds less at the next press: put again", async () => {
  stake(TAKE, 45n * U, 50n * U); waits(500n * U, 80n * U); show();
  await press(TAKE); expect(said()).toContain("Up to $5.00 of them would be yours");
  await change(() => stake(TAKE, 30n * U, 50n * U)); await press(TAKE);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $20.00 of them would be yours");
});
it.each(TAKES)("$name, the market settles between the presses: the whole part counts then, so the question is put again", async (w) => {
  stake(w, 100n * U, 100n * U); waits(5_000n * U, 800n * U); show(w);
  await press(w); expect(said()).toContain("None of them");
  await change(() => waits(5_000n * U, 800n * U, true)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $800.00 of them would be yours");
  await press(w); expect(h.sent.length).toBe(1);
});
it.each(WAYS)("$name, the other stakers leave between the presses: the same fees, a larger part, so the question is put again", async (w) => {
  stake(w, 10_000n * U, 100_000n * U, 10_000n * U); waits(500n * U, 80n * U); show(w);
  await press(w); expect(said()).toContain("Up to $0.80 of them would be yours");
  await change(() => stake(w, 100n * U, 100_000n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $80.00 of them would be yours");
});
it("the page still shows the old amount: that press is refused for the amount, and the next one is asked", async () => {
  stake(TAKE, 50n * U, 50n * U); waits(500n * U, 80n * U); show(); await press(TAKE);
  stake(TAKE, 30n * U, 50n * U); await press(TAKE); expect(said()).toContain("your stake pays $30.00 now, not $50.00");
  await waitFor(() => expect(screen.getByTestId("buffer-take").textContent).toBe("Withdraw $30.00"), { timeout: 3_000 });
  await press(TAKE); expect(h.sent).toEqual([]); expect(said()).toContain("Up to $20.00 of them would be yours");
});
it("a closed wallet keeps the yes as it was given, not a larger one", async () => {
  stake(TAKE, 50n * U, 50n * U); waits(500n * U, 80n * U); show(); await press(TAKE);
  h.walletClosed = 1; await press(TAKE); await change(() => stake(TAKE, 30n * U, 50n * U)); await press(TAKE);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $20.00 of them would be yours");
});
it.each([[10n * CENT, 1], [11n * CENT, 0]] as const)("told of none, and %s of it would be theirs at the next press: sent %i times", async (less, sent) => {
  stake(TAKE, 50n * U, 50n * U); waits(500n * U, 80n * U); show();
  await press(TAKE); expect(said()).toContain("if more than $550.00 waits by then, or more than $0.10 of it would be yours, you are asked again.");
  await change(() => stake(TAKE, 50n * U - less, 50n * U)); await press(TAKE); expect(h.sent.length).toBe(sent);
});
it.each([[22n * U, 1], [22n * U + CENT, 0]] as const)("told of $20.00, and %s at the next press: sent %i times", async (part, sent) => {
  stake(TAKE, 50n * U, 1_000n * U); waits(500n * U, 20n * U); show();
  await press(TAKE); await change(() => waits(500n * U, part)); await press(TAKE); expect(h.sent.length).toBe(sent);
});
it("a part that got smaller needs no second question", async () => {
  stake(TAKE, 30n * U, 50n * U); waits(500n * U, 80n * U); show();
  await press(TAKE); await change(() => stake(TAKE, 50n * U, 50n * U)); await press(TAKE); expect(h.sent.length).toBe(1);
});
it.each([["holds as much", 50n * U, 1], ["holds $20 less", 30n * U, 0]] as const)("the record is not read at the next press and the fund %s", async (_, then, sent) => {
  stake(TAKE, 50n * U, 50n * U); waits(500n * U, 80n * U); show(); await press(TAKE);
  await change(() => { stake(TAKE, then, 50n * U); waits(500n * U, null); }); await press(TAKE); expect(h.sent.length).toBe(sent);
});
it.each([["$545 wait", 545n * U, 1_000n * U, 1], ["the other stakers have left", 500n * U, 100n * U, 0], ["$545 wait and a twentieth of the fund has left", 545n * U, 950n * U, 0]] as const)("the record is not read at the next press, 500 dollars waited at the question, %s: the part is worked out from the one that was read", async (_, fees, total, sent) => {
  stake(TAKE, 1_000n * U, 100_000n * U, 1_000n * U); waits(500n * U, 80n * U); show(); await press(TAKE);
  await change(() => { waits(fees, null); stake(TAKE, total, 100_000n * U, total); }); await press(TAKE); expect(h.sent.length).toBe(sent);
});
it("the record is not read at the question: all that waits counts, and a part that is read later is inside it", async () => {
  stake(TAKE, 100n * U, 100_000n * U); waits(500n * U, null); show();
  await press(TAKE); expect(said()).toContain("Up to $500.00 of them would be yours");
  await change(() => waits(540n * U, 87n * U)); await press(TAKE); expect(h.sent.length).toBe(1);
});
it.each(WAYS)("$name, only fees come in, a twentieth more before the next press: out at the second press", async (w) => {
  stake(w, 50n * U, 50n * U); waits(500n * U, 80n * U); show(w);
  await press(w); await change(() => waits(525n * U, 84n * U)); await press(w); expect(h.sent.length).toBe(1);
});
