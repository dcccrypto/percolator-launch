// @vitest-environment happy-dom
/** The ways out of a loss buffer since program update 1, with the chain's answers made by hand: no limit in a resolved market, the waiting fees paid out in front, and what the panel offers meanwhile. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[][], waiting: null as unknown, payout: null as unknown, refuse: 0, no: "custom program error: 0x38d" as string | Error, asks: false, records: "", held: 0 }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0], read: { account: () => (h.held ? { lamports: h.held } : null) } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [], poolCloseIxs: async () => [], poolDepositIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async (_c: unknown, _m: unknown, _i: unknown, _a: unknown, part: boolean) => (h.records === "silent" && part ? new Promise(() => {}) : h.waiting), planPayoutFirst: async (_c: unknown, _a: unknown, stays?: () => void) => { if (h.payout === "silent") return new Promise(() => {}); if (h.payout === "none") { stays?.(); return null; } if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
/** what each send carried, by the program data of its instructions; `refuse`: so many sends are refused with `no` (909: somebody else has just paid the fees out); `asks`: the wallet is asked before the answer */
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (d: { wallet?: { signTransaction?: (x: unknown) => Promise<unknown> }; onStatus?: (m: string) => void }, _l: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => { const p = await plan(); h.sent.push(p.instructions.map((ix) => (ix.programId.equals(payer) ? "payout" : "step"))); if (h.asks) { d.onStatus?.(_l); await d.wallet?.signTransaction?.({}); } if (h.refuse) { h.refuse--; throw typeof h.no === "string" ? new Error(h.no) : h.no; } return { signature: "s" }; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { FEES_STAY, feesStayFirst, feesStayed, planBufferAdd, planBufferAsk, planBufferClose, planBufferTake, planLockedAsk, planLockedTake, sendBufferAdd, sendBufferOut, type Alone } from "@/lib/engine/addons/buffer";
import { FEE_ACCOUNT_SILENT } from "@/lib/engine/addons/launcher/fee-account";
import { SimulationRefusal } from "@/lib/tx";
import { resetRentCache } from "@/lib/rent-read";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const front = (accounts = 0) => ({ label: "claim your fees", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: Array.from({ length: accounts }, () => ({ pubkey: key(), isSigner: false, isWritable: true })), data: Buffer.from([2]) })] });
/** `cash` dollars behind 100 shares, all the wallet's */
const stake = (o: { cash?: bigint; unlock?: bigint; most?: bigint } = {}): StakeView => {
  const cash = (o.cash ?? 100n) * U, shares = 100n * U;
  return { address: key(), receipt: { shares }, pool: { address: key(), market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash, money: cash, pool: { totalShares: shares, dex }, closed: cash ? null : "the pool has lost everything" }, worth: cash, cooldownUntil: 0n, request: o.unlock === undefined ? null : { shares, most: (o.most ?? 100n) * U, unlockSlot: o.unlock } } as never;
};
const at = { receipt: key(), owner: wallet };
// the panel reads again 1.5 s after a press, also when its row is over by then: a cache of one row's own is gone by that time, so the rows share SWR's and empty it
const show = () => render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.stakes = []; h.sent = []; h.waiting = null; h.payout = null; h.refuse = 0; h.no = "custom program error: 0x38d"; h.asks = false; h.records = ""; h.held = 0; resetRentCache(); }); afterEach(() => { cleanup(); vi.useRealTimers(); });

it("a resolved market: the take is for the shares' full part, not the request's limit", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = { resolved: true, fees: 0n, toBuffer: 0n };
  const p = await planBufferTake(ctx, { ...at, shown: 103n * U });
  const take = p.instructions.find((ix) => ix.data.length === 17)!; expect(take.data.readBigUInt64LE(9)).toBe(101_970_000n); // 1 % under $103
});
it("a running market keeps the request's limit", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = { resolved: false, fees: 0n, toBuffer: 0n };
  await expect(planBufferTake(ctx, { ...at, shown: 103n * U })).rejects.toThrow("pays $100.00 now, not $103.00");
});
it("less than the button said, with the shares still worth it: no loss is named; after a loss it is", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = { resolved: false, fees: 0n, toBuffer: 0n };
  await expect(planBufferTake(ctx, { ...at, shown: 103n * U })).rejects.toThrow(/^Your stake pays \$100\.00 now, not \$103\.00\. Nothing was sent\./);
  h.stakes = [stake({ cash: 40n, unlock: 900n })];
  await expect(planBufferTake(ctx, { ...at, shown: 100n * U })).rejects.toThrow(/^A trader's loss was paid/);
});
it.each([["ask", () => planBufferAsk(ctx, at)], ["take", () => planBufferTake(ctx, at)], ["close", () => planBufferClose(ctx, at)]] as const)("%s: the waiting fees are paid out in front, and not when nothing waits", async (name, plan) => {
  h.stakes = [stake({ ...(name === "take" ? { unlock: 900n } : {}), ...(name === "close" ? { cash: 0n } : {}) })]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  expect((await plan()).instructions[0]!.programId).toEqual(payer);
  h.waiting = { resolved: false, fees: 0n, toBuffer: 0n };
  expect((await plan()).instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
const PAYOUT_FAILS = [["the node does not answer for the creator's account", new Error(FEE_ACCOUNT_SILENT)], ["the node refuses for rate", new Error("429 Too Many Requests")], ["no account can take the creator's part", "none"]] as const;
const WAYS = [["ask", () => planBufferAsk(ctx, at)], ["take", () => planBufferTake(ctx, at)]] as const;
const stakeFor = (name: string) => stake(name === "take" ? { unlock: 900n } : {});
it.each(WAYS.flatMap(([name, plan]) => PAYOUT_FAILS.map(([why, payout]) => [name, why, plan, payout] as const)))("%s, %s: the step goes alone and the plan says that the fees stay", async (name, _, plan, payout) => {
  h.stakes = [stakeFor(name)]; h.payout = payout; h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  const p = await plan();
  expect(p.feesStay).toBe(true); expect(p.first).toBeUndefined(); expect(p.instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
it.each(PAYOUT_FAILS)("close of a used-up stake, %s: a part of the waiting fees is its own, so the program would keep it: nothing is sent, and it says why", async (_, payout) => {
  h.stakes = [stake({ cash: 0n })]; h.payout = payout; h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  await expect(planBufferClose(ctx, at)).rejects.toThrow("the SOL of your receipt can come back once they are");
});
it("close of a used-up stake whose part of the waiting fees is under one atom: it goes alone", async () => {
  h.stakes = [{ ...stake({ cash: 0n }), receipt: { shares: 1n } }]; h.payout = new Error(FEE_ACCOUNT_SILENT); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  const p = await planBufferClose(ctx, at);
  expect(p.feesStay).toBeUndefined(); // no part of them is its own: nothing to tell
});
it("a silent payout holds a way out for 12 s and no longer", async () => {
  h.stakes = [stakeFor("take")]; h.payout = "silent"; h.waiting = { resolved: false, fees: 5n * U, toBuffer: U }; vi.useFakeTimers();
  let got: { feesStay?: true } | undefined; void planBufferTake(ctx, at).then((p) => { got = p; });
  await vi.advanceTimersByTimeAsync(11_999); expect(got).toBeUndefined(); await vi.advanceTimersByTimeAsync(1); expect(got).toMatchObject({ feesStay: true });
});
it("silent launch records: after 8 s the way out goes on, with the payout in front", async () => {
  h.stakes = [stakeFor("ask")]; h.records = "silent"; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: null }; vi.useFakeTimers();
  let got: Awaited<ReturnType<typeof planBufferAsk>> | undefined; void planBufferAsk(ctx, at).then((p) => { got = p; });
  await vi.advanceTimersByTimeAsync(8_000); expect(got!.instructions[0]!.programId).toEqual(payer);
});
it.each([["ask", () => planBufferAsk(ctx, at), undefined], ["take", () => planBufferTake(ctx, { ...at, shown: 8n * U }), 900n]] as const)("%s of a stake that is worth something only behind the payout: nothing is built and no loss is named", async (_, plan, unlock) => {
  h.stakes = [stake({ cash: 0n, ...(unlock ? { unlock } : {}) })]; h.payout = new Error(FEE_ACCOUNT_SILENT); h.waiting = { resolved: false, fees: 50n * U, toBuffer: 8n * U };
  await expect(plan()).rejects.toThrow("What your stake here is worth is in the fees that wait in this market");
});
/** the yes of somebody who was told of these $5.00 */
const AGREED = { at: 0, upTo: 550n * 10_000n };
const desk = () => ({ ctx, wallet: { publicKey: wallet, signTransaction: async (x: unknown) => x } }) as never;
const take = (alone: Alone) => planBufferTake(ctx, at, alone);
const running = (o: { cash?: bigint } = {}) => { h.stakes = [stake({ unlock: 900n, most: 100_000n, ...o })]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: 5n * U, atMost: 5n * U }; h.refuse = 1; };
const TOLD = "$5.00 of fees wait in this market and could not be paid out ahead of this. Up to $5.00 of them would be yours, and that stays in the market. Press again within 2 minutes to go on without them: if more than $5.50 waits by then, you are asked again. Nothing was sent.";
const saidNow = () => screen.getByTestId("buffer-said").textContent;
const press = async (id: string) => { const b = await screen.findByTestId(id); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(b); };
it("the chain refuses the payout before the wallet is asked: the page says that the fees would stay, and the second press goes without them", async () => {
  running(); h.no = "custom program error: 0x38e";
  show(); await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe(TOLD));
  expect(h.sent).toEqual([["payout", "step", "step", "step"]]); // behind the payout the take is built here, for what the payout brings
  h.refuse = 1; await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe(`It is in your wallet. ${feesStayed(5n * U)}`));
  expect(h.sent.slice(1)).toEqual([["payout", "step", "step", "step"], ["step", "step"]]);
});
it("a payout that cannot be read: the first press sends nothing and says what waits, the second goes on, and the one after that is told again", async () => {
  running(); h.refuse = 0; h.payout = new Error(FEE_ACCOUNT_SILENT);
  show(); await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe(TOLD)); expect(h.sent).toEqual([]);
  await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe(`It is in your wallet. ${feesStayed(5n * U)}`)); expect(h.sent).toEqual([["step", "step"]]);
  await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe(TOLD)); expect(h.sent.length).toBe(1);
});
// what a second press agrees to: no more waiting than was said, the same amount, and within 2 minutes
const waits = (fees: bigint) => { h.waiting = { resolved: false, fees, toBuffer: fees, atMost: fees }; };
const toldThen = async (fees = 5n * U, id = "buffer-take") => { running(); h.refuse = 0; h.payout = new Error(FEE_ACCOUNT_SILENT); waits(fees); show(); await press(id); await waitFor(() => expect(saidNow()).toContain("wait in this market")); };
const again = async (id = "buffer-take") => { await press(id); await waitFor(() => expect(saidNow()).not.toBe("")); await new Promise((r) => setTimeout(r, 40)); };
it.each([["$0.02", 20_000n, 500n * U, "$500.00"], ["$5.00, a cent over what was named", 5n * U, 5_510_000n, "$5.51"]] as const)("told of %s and more waits at the second press: it is said again and nothing is sent", async (_, first, then, sum) => {
  await toldThen(first); waits(then); await again();
  expect(h.sent).toEqual([]); expect(saidNow()).toContain(`Up to ${sum} of them would be yours`);
  await again(); await waitFor(() => expect(h.sent.length).toBe(1)); // the new sum is agreed to by one more press
});
it.each([["$5.00", 5n * U, 5_500_000n, "$5.50"], ["$0.02", 20_000n, 120_000n, "$0.12"], ["under a cent", 9_999n, 110_000n, "$0.11"]] as const)("told of %s, and no more than was named waits at the second press: it goes, and the page says what waited then", async (_, first, then, sum) => {
  await toldThen(first); waits(then); await press("buffer-take");
  await waitFor(() => expect(saidNow()).toContain(`The ${sum} of fees waiting`)); expect(h.sent).toEqual([["step", "step"]]);
});
it.each([[120_000, 1], [120_001, 0]] as const)("a second press %i ms later: sent %i times", async (later, sent) => {
  const now = vi.spyOn(Date, "now"), from = 1_800_000_000_000; now.mockReturnValue(from);
  await toldThen(); now.mockReturnValue(from + later); await again();
  expect(h.sent.length).toBe(sent); now.mockRestore();
});
it("told for one amount to ask for, another typed: it is said again and nothing is sent", async () => {
  h.stakes = [stake()]; h.payout = new Error(FEE_ACCOUNT_SILENT); waits(5n * U); show();
  const type = (v: string) => fireEvent.change(screen.getByTestId("buffer-out-amount"), { target: { value: v } });
  await press("buffer-ask"); type("1"); await press("buffer-out-submit"); await waitFor(() => expect(saidNow()).toContain("wait in this market"));
  type("100"); await again("buffer-out-submit"); expect(h.sent).toEqual([]);
  await again("buffer-out-submit"); await waitFor(() => expect(h.sent.length).toBe(1));
});
it("told, and the stake is no longer the one it was told for: it is said again and nothing is sent", async () => {
  await toldThen(); const now = stake({ unlock: 900n, cash: 200n });
  // one share less, and the button says the same $100.00: only the number of shares differs
  h.stakes = [{ ...now, address: (h.stakes[0] as StakeView).address, receipt: { shares: 99n * U }, request: { ...now.request!, shares: 99n * U } }];
  await new Promise((r) => setTimeout(r, 1_700)); await again(); // the page reads the stake again 1.5 s after a press
  expect(screen.getByTestId("buffer-take").textContent).toBe("Withdraw $100.00"); expect(h.sent).toEqual([]);
});
it("told, and the payout can be read at the second press: it goes in front and nothing stays", async () => {
  running(); h.refuse = 0; h.payout = new Error("429 Too Many Requests");
  show(); await press("buffer-take"); await waitFor(() => expect(saidNow()).toBe(TOLD));
  h.payout = front(); await press("buffer-take");
  await waitFor(() => expect(saidNow()).toBe("It is in your wallet.")); expect(h.sent).toEqual([["payout", "step", "step", "step"]]);
});
/** a payout in front that opens `opens` token accounts at the leaver's cost */
const opening = (opens: number) => ({ ...front(), opens });
it.each([["ask", () => planBufferAsk(ctx, at)], ["take", () => planBufferTake(ctx, at)], ["close", () => planBufferClose(ctx, at)]] as const)("%s: none of what waits would be the leaver's: no payout goes in front, and nothing is asked", async (name, plan) => {
  const s = stake({ ...(name === "take" ? { unlock: 900n } : {}), ...(name === "close" ? { cash: 0n } : {}) });
  h.stakes = [{ ...s, receipt: { shares: 50n * U }, request: s.request ? { ...s.request, shares: 50n * U } : null }];
  h.payout = opening(2); h.waiting = { resolved: false, fees: 1n, toBuffer: 0n, atMost: name === "close" ? 0n : 1n };
  const p = await plan();
  expect(p.instructions.some((ix) => ix.programId.equals(payer))).toBe(false); expect([p.paying, p.feesStay, p.accounts]).toEqual([undefined, undefined, undefined]);
});
it("the payout opens accounts: their SOL is said when the wallet is asked", async () => {
  running(); h.refuse = 0; h.payout = opening(2); h.asks = true;
  const said: string[] = [], wallet_ = { publicKey: wallet, signTransaction: async (x: unknown) => x };
  await sendBufferOut({ ctx, wallet: wallet_, onStatus: (m: string) => void said.push(m) } as never, "Waiting for your wallet…", take);
  expect(said).toContainEqual(expect.stringMatching(/^Your wallet also pays up to 0\.0030 SOL to open 2 token accounts for the fee payout, and does not get that back\. /));
});
/** a node that says what rent is: the chain's price of a byte */
const priced = { ...(ctx as object), conn: { getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 2_575 } } as never;
const usedUp = () => { h.stakes = [stake({ cash: 0n })]; h.waiting = { resolved: false, fees: 5n * U, toBuffer: 0n, atMost: 0n }; };
it("close of a used-up stake that would cost more SOL than it returns: nothing is sent, and it says both sums", async () => {
  usedUp(); h.payout = opening(1);
  await expect(planBufferClose(priced, at)).rejects.toThrow(/opens a token account at your cost: about 0\.0008 SOL, and closing returns about 0\.0007 SOL\. Nothing was sent\. Try again once those fees have been paid out\./);
});
it("no node has said what rent is: a close of an older receipt, which holds more than an account can cost at the chain's price, is not held back", async () => {
  usedUp(); h.payout = opening(1); h.held = 1_300_480;
  expect((await planBufferClose(ctx, at)).instructions[0]!.programId).toEqual(payer);
});
it("no node has said what rent is, and two accounts cost more than the receipt at any price: nothing is sent", async () => {
  usedUp(); h.payout = opening(2); h.held = 1_300_480;
  await expect(planBufferClose(ctx, at)).rejects.toThrow(/2 token accounts at your cost: about 0\.0016 SOL, and closing returns about 0\.0014 SOL/);
});
it("close of a used-up stake whose receipt holds more than the accounts would cost: it goes, behind the payout", async () => {
  h.stakes = [stake({ cash: 0n })]; h.payout = opening(1); h.waiting = { resolved: false, fees: 5n * U, toBuffer: 0n, atMost: 0n }; h.held = 5_000_000;
  expect((await planBufferClose(ctx, at)).instructions[0]!.programId).toEqual(payer);
});
const waitsIn = (o: object) => ({ resolved: false, fees: 5n * U, toBuffer: 5n * U, atMost: 5n * U, ...o });
it.each([
  ["a take whose request is at what the shares are worth already", () => planBufferTake(ctx, at), { unlock: 900n }, {}],
  ["an opening stake's take whose request is at what the shares are worth already", () => planLockedTake(locking, at), { unlock: 900n }, {}],
  ["an ask from a fund under the Launcher's line", () => planBufferAsk(ctx, at), {}, { toBuffer: 0n }],
  ["a take from a fund under the Launcher's line, with room under its request", () => planBufferTake(ctx, at), { unlock: 900n, most: 200n }, { toBuffer: 0n }],
] as const)("%s: the payout would open accounts and bring the leaver nothing, so none goes in front and nothing is asked", async (_, plan, o, w) => {
  h.stakes = [stake(o)]; h.payout = opening(2); h.waiting = waitsIn(w);
  const p = await plan();
  expect(p.instructions.some((ix) => ix.programId.equals(payer))).toBe(false); expect([p.paying, p.feesStay, p.accounts]).toEqual([undefined, undefined, undefined]);
});
it.each([
  ["a take with room under its request", () => planBufferTake(ctx, at), { unlock: 900n, most: 101n }, {}],
  ["a take in a settled market, where the request has no limit", () => planBufferTake(ctx, at), { unlock: 900n }, { resolved: true, settled: true }],
  ["a settled market, which Launcher is there not read", () => planBufferTake(ctx, at), { unlock: 900n }, { settled: true, unread: true }],
  ["which Launcher's line holds not read", () => planBufferAsk(ctx, at), {}, { toBuffer: 0n, unread: true, unreadPart: true }],
] as const)("%s: the payout goes in front, though it opens accounts", async (_, plan, o, w) => {
  h.stakes = [stake(o)]; h.payout = opening(2); h.waiting = waitsIn(w);
  expect((await plan()).instructions[0]!.programId).toEqual(payer);
});
it("what waits is under a cent: no sum is named", () => { expect(feesStayFirst(9_999n, 10_000n)).toMatch(/^Fees wait in this market/); expect(feesStayFirst(10_000n, 10_000n)).toMatch(/^\$0\.01 of fees wait/); });
it("a payout too long to go with the step, and refused: the step goes alone", async () => {
  running(); h.payout = front(34); h.no = "custom program error: 0x38e";
  await expect(sendBufferOut(desk(), "x", take)).rejects.toThrow("to go on without them"); expect(h.sent.length).toBe(1);
  h.sent = []; h.refuse = 1;
  expect(await sendBufferOut(desk(), "x", take, AGREED)).toMatchObject({ feesStay: true });
  expect(h.sent.length).toBe(2); expect(h.sent[1]).toEqual(["step", "step"]);
});
it("a wallet with too little SOL for the accounts that the payout opens: the step goes alone", async () => {
  running(); h.no = "Transaction simulation failed: insufficient funds for rent";
  expect(await sendBufferOut(desk(), "x", take, AGREED)).toMatchObject({ feesStay: true }); expect(h.sent[1]).toEqual(["step", "step"]);
});
/** a refusal of the test run that carries no program error number: the runtime's own */
const runtimeNo = (err: unknown) => new SimulationRefusal(err, []);
it("the test run refuses the payout with an error of the runtime, no program's number: the step goes alone", async () => {
  running(); h.no = runtimeNo({ InstructionError: [2, "ProgramFailedToComplete"] });
  expect(await sendBufferOut(desk(), "x", take, AGREED)).toMatchObject({ feesStay: true }); expect(h.sent[1]).toEqual(["step", "step"]);
});
it("the test run says that the wallet has no account: no payout is blamed, and nothing is sent again", async () => {
  running(); h.no = runtimeNo("AccountNotFound");
  await expect(sendBufferOut(desk(), "x", take, AGREED)).rejects.toThrow("AccountNotFound"); expect(h.sent.length).toBe(1);
});
it("somebody else was first: nothing is said about fees that stay", async () => {
  running(); expect((await sendBufferOut(desk(), "x", take)).feesStay).toBeUndefined(); expect(h.sent.length).toBe(2);
});
it.each([["a failure that is not the chain's no", "the window was closed", {}], ["a stake that is there only behind the payout", "custom program error: 0x38e", { cash: 0n }]] as const)("%s: not sent again", async (_, no, o) => {
  running(o); h.no = no;
  await expect(sendBufferOut(desk(), "x", take)).rejects.toThrow(no); expect(h.sent.length).toBe(1);
});
it.each([["909", "custom program error: 0x38d", "paid out a moment ago"], ["another code", "custom program error: 0x38e", "custom program error: 0x38e"]])("refused with %s after the wallet was asked: not sent again", async (_, no, said) => {
  running(); h.no = no; h.asks = true;
  await expect(sendBufferOut(desk(), "x", take)).rejects.toThrow(said); expect(h.sent.length).toBe(1);
});
it("a deposit refused with 909 after the wallet was asked says what happened, not that there are no earnings to claim", async () => {
  running(); h.asks = true;
  await expect(sendBufferAdd(desk(), "x", { market, owner: wallet, amount: U, receipt: key() })).rejects.toThrow("paid out a moment ago");
});
it("a stake that was not read in full does not tell its owner to ask again", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; show();
  expect(await screen.findByTestId("buffer-gain")).toBeTruthy(); cleanup();
  h.stakes = [{ ...stake({ cash: 103n, unlock: 900n }), unsure: true }]; show();
  await screen.findByTestId("buffer-unsure"); expect(screen.queryByTestId("buffer-gain")).toBeNull();
});
it("a deposit does not wait for the creator's account: it goes alone", async () => {
  h.payout = new Error(FEE_ACCOUNT_SILENT);
  const p = await planBufferAdd(ctx, { market, owner: wallet, amount: U, receipt: key() });
  expect(p.label).toBe("stake in the insurance fund"); expect(p.instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
it("too long for one transaction: the payout is not left out, it goes first by itself", async () => {
  h.stakes = [stake({ unlock: 900n })]; h.payout = front(34); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  const p = await planBufferTake(ctx, at);
  expect(p.first).toBe(h.payout); expect(p.instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
it("a take with nothing in the buffer before the payout in front: it is offered and built for what the payout brings", async () => {
  h.stakes = [stake({ cash: 0n, unlock: 900n })]; h.payout = front(); h.waiting = { resolved: false, fees: 50n * U, toBuffer: 8n * U };
  const p = await planBufferTake(ctx, at);
  expect(p.instructions[0]!.programId).toEqual(payer); expect(p.instructions.find((ix) => ix.data.length === 17)!.data.readBigUInt64LE(9)).toBe(7_920_000n);
});
it("somebody else paid out first: the press sends the step once more, alone", async () => {
  h.stakes = [stake({ unlock: 900n })]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U }; h.refuse = 1;
  show(); fireEvent.click(await screen.findByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["payout", "step", "step"], ["step", "step"]]));
});
it("used up while fees wait that cannot be paid out from here: no button that the program would refuse", async () => {
  h.stakes = [{ ...stake({ cash: 0n }), waiting: { resolved: false, fees: 5n * U, toBuffer: null } }]; show();
  expect((await screen.findByTestId("buffer-row")).textContent).toContain("Fees still wait in this market"); expect(screen.queryByTestId("buffer-close")).toBeNull();
});
it.each([["nothing waits", undefined], ["the fees can be paid out in front", { resolved: false, fees: 5n * U, toBuffer: 0n }], ["what waits is under one atom for this stake", { resolved: false, fees: 0n, toBuffer: null }]] as const)("used up and %s: the SOL can be got back", async (_, waiting) => {
  h.stakes = [{ ...stake({ cash: 0n }), waiting }]; show();
  expect(await screen.findByTestId("buffer-close")).toBeTruthy();
});

/** the opening stake, which its lock takes out: the same stake of the same fund */
const locking = { ...(ctx as object), dep: { openingStake: { program: key() }, risk: { program: key() } } } as never;
it("an opening stake in a resolved market: the lock takes the shares' full part", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = { resolved: true, fees: 0n, toBuffer: 0n };
  const p = await planLockedTake(locking, { ...at, shown: 103n * U });
  expect(p.instructions.find((ix) => ix.data.length === 17)!.data.readBigUInt64LE(9)).toBe(101_970_000n);
});
it.each([["ask", () => planLockedAsk(locking, at)], ["take", () => planLockedTake(locking, at)]] as const)("an opening stake, %s: a payout that cannot be read is left out, and the plan says that the fees stay", async (name, plan) => {
  h.stakes = [stake(name === "take" ? { unlock: 900n } : {})]; h.payout = new Error(FEE_ACCOUNT_SILENT); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  expect(await plan()).toMatchObject({ feesStay: true });
});
it.each([["ask", () => planLockedAsk(locking, at)], ["take", () => planLockedTake(locking, at)]] as const)("an opening stake, %s: the waiting fees are paid out in front, and not when nothing waits", async (name, plan) => {
  h.stakes = [stake(name === "take" ? { unlock: 900n } : {})]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  expect((await plan()).instructions[0]!.programId).toEqual(payer);
  h.waiting = { resolved: false, fees: 0n, toBuffer: 0n };
  expect((await plan()).instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
it("an opening stake, ask: a payout that cannot be read is said before the wallet is asked, and the second press asks", async () => {
  h.stakes = [{ ...stake(), lock: { at: "free", end: null, amount: 100n * U } }]; h.payout = new Error(FEE_ACCOUNT_SILENT); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U, atMost: U };
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={locking} wallet={wallet} market={market} /></SWRConfig>);
  await press("buffer-ask"); await waitFor(() => expect(saidNow()).toBe(feesStayFirst(5n * U, U))); expect(h.sent).toEqual([]);
  await press("buffer-ask"); await waitFor(() => expect(h.sent.length).toBe(1)); await waitFor(() => expect(saidNow()).toContain(feesStayed(5n * U)));
});
it("an opening stake, somebody else paid out first: the press sends the step once more, alone", async () => {
  h.stakes = [{ ...stake({ unlock: 900n }), lock: { at: "free", end: null, amount: 100n * U } }]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U }; h.refuse = 1;
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={locking} wallet={wallet} market={market} /></SWRConfig>);
  fireEvent.click(await screen.findByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["payout", "step", "step"], ["step", "step"]]));
});
it("the third question's yes reaches a tenth more, as the first two do", async () => {
  await toldThen(50n * U); waits(65n * U); await again(); waits(84_500_000n); await again(); expect(saidNow()).toContain("if more than $92.95 waits by then");
  waits(164n * U); await again(); expect(h.sent).toEqual([]); expect(saidNow()).toContain("if more than $180.40 waits by then");
});
it("where Deposit waits for something, the row says for what, in Deposit's place; Withdraw stays", async () => {
  h.stakes = [stake()]; h.payout = front(); h.waiting = { resolved: true };
  render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} over unlisted="Deposit appears once the market list is read." /></SWRConfig>);
  expect((await screen.findByTestId("buffer-deposit-waits")).textContent).toBe("Deposit appears once the market list is read.");
  expect(screen.queryByTestId("buffer-deposit")).toBeNull(); expect(screen.getByTestId("buffer-ask")).toBeTruthy();
});

it("the stake says beforehand what a payout in front can cost, where a Launcher is deployed and only there: on a stake, and on an opening stake that is held or free", async () => {
  const said = "Before a withdrawal, the fees that wait here are paid out where that can be done and part of them is yours. Where that opens a token account that is not yours, your wallet pays its rent (up to about 0.0045 SOL in all) and does not get it back.";
  const open = async (dep: object, lock?: "held" | "free") => {
    h.stakes = [lock ? { ...stake(), lock: { at: lock, end: null, amount: 100n * U } } : stake()];
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={{ ...(ctx as object), dep } as never} wallet={wallet} market={market} /></SWRConfig>);
    await screen.findByTestId("buffer-row");
    screen.getAllByRole("button", { name: /^About / }).forEach((b) => fireEvent.click(b));
    const text = document.body.textContent; cleanup(); return text;
  };
  const opening_ = { openingStake: { program: key() }, risk: { program: key() } }, there = { program: key(), cfg: key() };
  expect(await open({ launcher: there })).toContain(said);
  expect(await open({ ...opening_, launcher: there }, "held")).toContain(said);
  expect(await open({ ...opening_, launcher: there }, "free")).toContain(said);
  expect(await open({})).not.toContain("does not get it back");
});
