// @vitest-environment happy-dom
/** Leaving the insurance fund while fees wait: for which changes of the market between two presses the question is put again. Presses of the real panel; the chain's answers are made by hand. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stake: null as unknown, sent: [] as string[][], waiting: null as unknown, payout: null as unknown, walletClosed: 0, /** the market as it was read with the stake, without its record */ part: (a: unknown) => { const w = a as { fees: bigint }; return w.fees ? { ...w, toBuffer: null, atMost: null } : w; }, /** the app gives an answer of the last 2 s again until it is told to forget it */ keeps: false, kept: null as unknown, /** the site's own rule on the starting stake: how often a press asks it, what stays in, whether it refuses */ rule: 0, keep: 0n, refuses: false, shares: [] as unknown[], looks: 0, busy: [] as number[], record: null as null | (() => Promise<void>), wait: null as null | (() => Promise<void>) }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => { if (h.busy.includes(++h.looks)) throw new Error("429 Too Many Requests"); const at = h.waiting, now = { stake: h.stake, read: { account: () => at } }; return h.keeps ? (h.kept ??= now) : now; }, poolWithdrawIxs: async () => [], poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.shares.push(a.shares); return []; } }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async (_c: unknown, _m: unknown, _i: unknown, a: unknown, part: boolean) => { if (!part) return h.part(a); await h.record?.(); return a; }, planPayoutFirst: async () => { await h.wait?.(); if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/components/lean/addons/useStakeRule", async (orig) => ({ ...(await orig<object>()), mayTake: async () => { h.rule++; if (h.refuses) throw new Error("more than this site offers"); }, keptAtPress: async () => { h.rule++; if (h.refuses) throw new Error("more than this site offers"); return { hold: "runs", keep: h.keep, row: h.stake }; } }));
vi.mock("@/lib/engine/poll", async (orig) => { const o = await orig<{ invalidateDeduped(): void; invalidateReads(): void }>(); return { ...o, invalidateDeduped: () => { h.kept = null; o.invalidateDeduped(); }, invalidateReads: () => { h.kept = null; o.invalidateReads(); } }; });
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
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.sent = []; h.payout = new Error("429 Too Many Requests"); h.walletClosed = 0; h.rule = 0; h.keep = 0n; h.refuses = false; h.shares = []; h.keeps = false; h.kept = null; h.looks = 0; h.busy = []; h.record = h.wait = null; });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const enabled = async (id: string) => { const b = await screen.findByTestId(id, undefined, { timeout: 3_000 }); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false), { timeout: 3_000 }); return b; };
const said = () => screen.getByTestId("buffer-said").textContent!;
async function press(w: Way) {
  if (!w.take && !w.locked) { if (!screen.queryByTestId("buffer-out-box")) fireEvent.click(await enabled("buffer-ask")); fireEvent.click(await screen.findByTestId("buffer-out-max", undefined, { timeout: 3_000 })); }
  fireEvent.click(await enabled(w.take ? "buffer-take" : w.locked ? "buffer-ask" : "buffer-out-submit"));
  await waitFor(() => expect(said()).toBeTruthy(), { timeout: 3_000 });
}
const change = async (then: () => void) => { then(); await act(async () => { await forget(() => true); }); };

const SUMS = [["the smaller sums", 50n * U, 30n * U, 500n * U, 80n * U, "$20.00"], ["the larger sums", 5_000n * U, 100n * U, 40_000n * U, 6_400n * U, "$4,900.00"]] as const;
const HOW = [["cannot be read", false], ["is refused by the chain", true]] as const;
const claim = () => ({ label: "claim", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: [], data: Buffer.from([2]) })] });
it.each(TAKES.flatMap((w) => SUMS.flatMap(([what, ...s]) => HOW.map(([how, built]) => [w.name, what, how, w, built, s] as const))))("%s, the fund changes, %s, the payout %s: the question is put again with the new part, and the press after goes", async (_, __, ___, w, built, [most, then, fees, part, yours]) => {
  if (built) h.payout = claim();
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
it.each(TAKES.flatMap((w) => ([["as it was", 50n * U, 1], ["changed", 30n * U, 0]] as const).map(([what, then, sent]) => [w.name, what, w, then, sent] as const)))("%s, the record is not read at the next press and the fund is %s", async (_, __, w, then, sent) => {
  stake(w, 50n * U, 50n * U); waits(500n * U, 80n * U); show(w); await press(w);
  await change(() => { stake(w, then, 50n * U); waits(500n * U, null); }); await press(w); expect(h.sent.length).toBe(sent);
  if (!sent) expect(said()).toContain("Up to $20.00 of them would be yours");
});
const UNREAD = [["$545 wait", 545n * U, 1_000n * U, ""], ["the other stakers have left", 500n * U, 100n * U, "$80.00"], ["$545 wait and a twentieth of the fund has left", 545n * U, 950n * U, "$9.18"]] as const;
it.each(WAYS.flatMap((w) => UNREAD.map(([what, ...x]) => [w.name, what, w, x] as const)))("%s, the record is not read at the next press, 500 dollars waited at the question, %s: the part is worked out from the one that was read", async (_, __, w, [fees, total, yours]) => {
  stake(w, 1_000n * U, 100_000n * U, 1_000n * U); waits(500n * U, 80n * U); show(w); await press(w);
  await change(() => { waits(fees, null); stake(w, total, 100_000n * U, total); }); await press(w); expect(h.sent.length).toBe(yours ? 0 : 1);
  if (yours) expect(said()).toContain(`Up to ${yours} of them would be yours`);
});
/** what a market whose record gives the fund 16 % pays into it: whole atoms, rounded down */
const sixteen = (fees: bigint) => (fees * 1_600n) / 10_000n, named = () => { const t = /Up to \$([\d,.]+) of them/.exec(said()); return t ? Number(t[1]!.replace(/,/g, "")) : 0; };
it("the part that is worked out is the record's own, to the atom", async () => {
  stake(TAKE, 100n * U, 100_000n * U); waits(9_999_991n, sixteen(9_999_991n)); show(); await press(TAKE); expect(said()).toContain("or more than $1.76 of it would be yours");
  await change(() => waits(11n * U, null)); await press(TAKE); expect(h.sent.length).toBe(1);
});
it.each(WAYS.flatMap((w) => [1n, 5n, 12n, 30n, 62n, 9_999n].map((few) => [w.name, few, w] as const)))("%s, %s atoms wait when the record is read, then a thousand dollars and it is not read: all that waits is named", async (_, few, w) => {
  stake(w, 100n * U, 100_000n * U); waits(few, sixteen(few)); show(w); await press(w);
  await change(() => waits(1_000n * U, null)); await press(w); expect(h.sent).toEqual([]); expect(named()).toBe(1_000);
});
it.each(WAYS)("$name, a market whose record gives the fund nothing, not read at the next press: none of it is theirs, so it goes", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(500n * U, 0n); show(w); await press(w); expect(said()).toContain("None of them");
  await change(() => waits(500n * U, null)); await press(w); expect(h.sent.length).toBe(1);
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
// what changes while a press waits for the record (8 s at most) or the payout (12 s at most): the wallet opens on what is there after the wait
const LEAVE = (w: Way) => stake(w, 100n * U, 100_000n * U), many = (w: Way) => { stake(w, 10_000n * U, 100_000n * U, 10_000n * U); waits(500n * U, 80n * U); };
/** once, `ms` into the next wait */
const during = (at: "record" | "wait", then: () => void, ms = 20) => { h[at] = async () => { h[at] = null; await new Promise((r) => setTimeout(r, ms)); then(); }; };
const WAITS = [["the record is waited for", "record", false], ["the payout is waited for", "wait", false], ["the payout is waited for, and then refused by the chain", "wait", true]] as const;
it.each(WAYS.flatMap((w) => WAITS.map(([what, at, built]) => [w.name, what, w, at, built] as const)))("%s, the other stakers leave while %s: the question is put again with the new part, and the press after goes", async (_, __, w, at, built) => {
  if (built) h.payout = claim();
  many(w); show(w); await press(w); during(at, () => LEAVE(w)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $80.00 of them would be yours");
  await press(w); expect(h.sent.length).toBe(1);
});
it.each(WAYS)("$name, refused by the chain, and the other stakers leave while the record is read for the step alone: put again", async (w) => {
  many(w); h.payout = claim(); show(w); await press(w);
  h.record = async () => { during("record", () => LEAVE(w)); }; await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $80.00 of them would be yours");
});
it.each(TAKES)("$name, the market settles while the payout is waited for: put again", async (w) => {
  stake(w, 100n * U, 100n * U); waits(5_000n * U, 800n * U); show(w); await press(w); during("wait", () => waits(5_000n * U, 800n * U, true)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $800.00 of them would be yours");
});
it.each(TAKES)("$name, the fund changes while the payout is waited for: the amount on the button is not paid, and nothing is sent", async (w) => {
  stake(w, 50n * U, 50n * U); waits(500n * U, 80n * U); show(w); await press(w); during("wait", () => stake(w, 30n * U, 50n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("your stake pays $30.00 now, not $50.00");
});
it.each(WAYS)("$name, more fees than the named limit come in while the payout is waited for: put again with the new sum", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(500n * U, 80n * U); show(w); await press(w); during("wait", () => waits(600n * U, 96n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("$600.00 of fees wait"); expect(said()).toContain("Up to $96.00 of them would be yours");
});
it.each(WAYS)("$name, the fees are paid out by somebody else while the payout is waited for: nothing stays, so it goes and no fees are named", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(500n * U, 80n * U); show(w); await press(w); during("wait", () => waits(0n, 0n)); await press(w);
  expect(h.sent.length).toBe(1); expect(said()).not.toContain("fees");
});
it.each(WAYS)("$name, the node is busy at the look after the wait: it is asked again, and the press goes", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(500n * U, 80n * U); show(w); await press(w); h.busy = [h.looks + 2]; await press(w);
  await waitFor(() => expect(h.sent.length).toBe(1), { timeout: 3_000 });
});
it("a silent node: the change comes 5 s into the 12 s of the payout", async () => {
  stake(TAKE, 100n * U, 100n * U); waits(5_000n * U, 800n * U); show(); await press(TAKE); const b = await enabled("buffer-take");
  vi.useFakeTimers(); h.wait = () => { h.wait = null; setTimeout(() => waits(5_000n * U, 800n * U, true), 5_000); return new Promise(() => {}); }; fireEvent.click(b);
  for (let i = 0; i < 30; i++) await act(async () => { await vi.advanceTimersByTimeAsync(500); }); vi.useRealTimers();
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $800.00 of them would be yours");
});
it("the look after the wait is a new one, not the kept answer of the first", async () => {
  many(TAKE); show(); await press(TAKE); h.keeps = true; during("wait", () => LEAVE(TAKE)); await press(TAKE);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $80.00 of them would be yours");
});
it.each(WAYS)("$name, the record is waited for once in a press", async (w) => {
  many(w); show(w); await press(w); let asked = 0; h.record = async () => { asked++; }; await press(w);
  expect(h.sent.length).toBe(1); expect(asked).toBe(1);
});
it.each(WAYS)("$name, a few atoms wait when the press begins and a thousand dollars after the wait: all that waits is named", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(5n, 0n); show(w); await press(w); during("wait", () => waits(1_000n * U, sixteen(1_000n * U))); await press(w);
  expect(h.sent).toEqual([]); expect(named()).toBe(1_000);
});
it.each(TAKES)("$name, told of a thousand dollars and none of it theirs; a few atoms when the press begins, the same sum and a settled market after the wait: put again", async (w) => {
  stake(w, 100n * U, 100n * U); waits(1_000n * U, 160n * U); show(w); await press(w); expect(said()).toContain("None of them");
  waits(5n, 0n); during("wait", () => waits(1_000n * U, 160n * U, true)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $160.00 of them would be yours");
});
it.each(WAYS)("$name, the record is read for the first time when the press begins, and more fees come in during the wait: the question names the part by it", async (w) => {
  stake(w, 100n * U, 100_000n * U); waits(500n * U, null); show(w); await press(w); expect(said()).toContain("Up to $500.00 of them");
  waits(500n * U, 80n * U); during("wait", () => waits(600n * U, 96n * U)); await press(w);
  expect(h.sent).toEqual([]); expect(said()).toContain("Up to $96.00 of them would be yours");
});
// the site's own rule on the starting stake belongs to the press, not to the look after the wait
const PLAIN = WAYS.filter((w) => !w.locked);
it.each(PLAIN)("$name, the site's rule is asked once in a press", async (w) => {
  many(w); show(w); await press(w); h.rule = 0; await press(w); expect(h.sent.length).toBe(1); expect(h.rule).toBe(1);
});
it.each(PLAIN)("$name, the site's rule refuses when the press begins: nothing is sent", async (w) => {
  many(w); show(w); await press(w); h.refuses = true; await press(w); expect(h.sent).toEqual([]); expect(said()).toContain("more than this site offers");
});
it("ask, what the rule keeps in is kept in after the wait too, at the price of then", async () => {
  const w = WAYS[0]!; stake(w, 100n * U, 0n); waits(500n * U, 80n * U); show(w); h.keep = 40n * U;
  const some = async () => { if (!screen.queryByTestId("buffer-out-box")) fireEvent.click(await enabled("buffer-ask")); fireEvent.change(await screen.findByTestId("buffer-out-amount", undefined, { timeout: 3_000 }), { target: { value: "60" } }); fireEvent.click(await enabled("buffer-out-submit")); await waitFor(() => expect(said()).toBeTruthy()); };
  await some(); during("wait", () => stake(w, 99_500_000n, 0n)); await some(); expect(h.sent.length).toBe(1);
  expect(h.shares.at(-1)).toBe(100n * U - 40_201_006n); // $40 at $99.50 for a hundred shares, rounded up
});
it.each([CENT, CENT + 1n, 123_457n])("%s atoms, a cent or more, are enough to know the record's split: from there the part is named to the cent", async (first) => {
  stake(TAKE, 100n * U, 100_000n * U); waits(first, sixteen(first)); show(); await press(TAKE);
  await change(() => waits(1_000n * U, null)); await press(TAKE); expect(h.sent).toEqual([]); expect(said()).toContain("Up to $160.00 of them would be yours");
});
