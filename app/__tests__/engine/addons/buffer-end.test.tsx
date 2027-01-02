// @vitest-environment happy-dom
/** The end of a market whose launcher config keeps the stakers' part of the fees (percolator-lean companions/docs/market-end.md): the way out is Launcher `Leave`, the sums count that part, and one press asks again. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[][], waiting: null as unknown, payout: null as unknown }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0], read: { account: () => null } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [], poolCloseIxs: async () => [], poolDepositIxs: async () => [],
  poolCancelIxs: async () => [new (await import("@solana/web3.js")).TransactionInstruction({ programId: (await import("@solana/web3.js")).SystemProgram.programId, keys: [], data: Buffer.from([5]) })] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => h.waiting, planPayoutFirst: async (_c: unknown, _a: unknown, stays?: () => void) => { if (h.payout === "none") { stays?.(); return null; } return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (orig) => ({ ...(await orig<object>()), readHold: async () => null }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => { const p = await plan(); h.sent.push(p.instructions.map(nameOf)); return { signature: "s" }; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { askProblem, planBufferAgain, planBufferAsk, planBufferClose, planBufferTake, planLockedTake, sharesFor, stakeNow, END_MAY_COME, EndMayCome, GIVES_UP_LATER, LockLeaves, NOTHING_LEFT_OUT } from "@/lib/engine/addons/buffer";
import { FEES_FIRST, leaveIx } from "@/lib/engine/addons/launcher/at-end";
import { asTheyPayNow } from "@/lib/engine/addons/stake-now";
import { leavingNow, purseAndStakes, receiptsOf, type Leaving } from "@/lib/engine/addons/taken";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), launcher = key(), insurance = key(), core = key(), lockProgram = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: { launcher: { program: launcher, cfg: key() } }, lean: { deployment: { programs: { percolator: core, insuranceModule: insurance }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const nameOf = (ix: TransactionInstruction): string => (ix.programId.equals(payer) ? "payout" : ix.programId.equals(launcher) ? `leave ${ix.data.readBigUInt64LE(1)} ${ix.data.readBigUInt64LE(9)}` : ix.programId.equals(insurance) ? `pool ${ix.data[0]}`  : ix.programId.equals(lockProgram) ? "lock" : ix.data[0] === 5 ? "cancel" : "token account");
const front = () => ({ label: "claim your fees", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: [], data: Buffer.from([2]) })] });
const atEnd = (kept: bigint, unsplit = 0n) => ({ record: key(), cfg: key(), kept: kept * U, unsplit });
/** `cash` dollars behind 100 shares, all the wallet's; `kept`: dollars of fees that are held for the stakers */
const stake = (o: { cash?: bigint; unlock?: bigint; most?: bigint; kept?: bigint } = {}): StakeView => {
  const cash = (o.cash ?? 100n) * U, shares = 100n * U;
  return { address: key(), receipt: { shares }, pool: { address: key(), market, marketId: 1n, withdrawDelaySlots: 4_500n, cooldownSlots: 0n, slot: 10_000n, cash, money: cash, pool: { totalShares: shares, dex }, closed: cash ? null : "the pool has lost everything" }, worth: cash, cooldownUntil: 0n,
    request: o.unlock === undefined ? null : { shares, most: (o.most ?? 100n) * U, unlockSlot: o.unlock }, ...(o.kept === undefined ? {} : { atEnd: atEnd(o.kept) }) } as never;
};
const ended = (kept: bigint, fees = 0n) => ({ resolved: false, settled: true, fees: fees * U, toBuffer: 0n, atMost: 0n, atEnd: atEnd(kept, fees * U) });
const at = { receipt: key(), owner: wallet };
/** a running market that will keep the stakers' part once it has ended */
const willKeep = { resolved: false, settled: false, fees: 0n, toBuffer: 0n, atMost: 0n, keeps: true };

const show = () => render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.stakes = []; h.sent = []; h.waiting = null; h.payout = null; }); afterEach(cleanup);

it("the take is Launcher Leave, behind the payout of the fees that wait: the buffer's part at the request's limit, and the part of the kept fees with it", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = ended(50n, 5n); h.payout = front();
  const p = await planBufferTake(ctx, { ...at, shown: 150n * U });
  expect(p.instructions.map(nameOf)).toEqual(["payout", "token account", `leave ${100n * U} ${99n * U}`, expect.stringContaining("pool ")]);
});
it("in an ended market that keeps, the take is Leave also while nothing is kept: a payout that lands first takes nothing from the leaver", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = ended(0n);
  expect((await planBufferTake(ctx, at)).instructions.map(nameOf)).toEqual(["token account", `leave ${100n * U} ${99n * U}`, expect.stringContaining("pool ")]);
});
it("in a market that does not keep the take is the pool's own and nothing more", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })];
  await expect(planBufferTake(ctx, at)).resolves.toBeDefined();
});
it("before the end of a market that will keep, nothing is signed until the page has said that fees on their way stay behind when the market ends first", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = willKeep;
  await expect(planBufferTake(ctx, at)).rejects.toThrow(EndMayCome);
  await expect(planBufferTake(ctx, at)).rejects.toThrow(END_MAY_COME);
  expect((await planBufferTake(ctx, { ...at, told: true })).instructions.map(nameOf)).toEqual(["token account", expect.stringContaining("pool ")]);
});
it("a used-up stake of an ended market leaves through Leave also while nothing is kept", async () => {
  h.stakes = [stake({ cash: 0n })]; h.waiting = ended(0n);
  expect((await planBufferClose(ctx, at)).instructions.map(nameOf)).toEqual(["token account", "leave 0 0", expect.stringContaining("pool ")]);
});
it("the take of a lock says what it leaves behind before anything is signed, and goes once that was told", async () => {
  const locked = { ...(ctx as object), dep: { launcher: { program: launcher, cfg: key() }, openingStake: { program: lockProgram }, risk: { program: key() } } } as never;
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.waiting = ended(8n);
  await expect(planLockedTake(locked, at)).rejects.toThrow(LockLeaves);
  await expect(planLockedTake(locked, { ...at, said: 1n * U })).rejects.toThrow("cannot take its part, $8.00");
  expect((await planLockedTake(locked, { ...at, said: 8n * U })).instructions.map(nameOf)).toEqual(["token account", "lock"]);
  h.waiting = willKeep;
  await expect(planLockedTake(locked, at)).rejects.toThrow(END_MAY_COME);
  expect((await planLockedTake(locked, { ...at, told: true })).instructions.map(nameOf)).toEqual(["token account", "lock"]);
});
it("the page: says it before the press of a take in a market that will keep, and a lock that could not be read waits", async () => {
  h.stakes = [{ ...stake({ cash: 103n, unlock: 900n }), keeps: true }]; h.waiting = willKeep;
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-may-end").textContent).toBe(END_MAY_COME));
  fireEvent.click(screen.getByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["token account", expect.stringContaining("pool ")]]));
  cleanup(); await forget(() => true, undefined, { revalidate: false });
  h.stakes = [{ ...stake({ cash: 103n, unlock: 900n }), lock: { at: "free" }, unsure: true }];
  show();
  await waitFor(() => expect((screen.getByTestId("buffer-take") as HTMLButtonElement).disabled).toBe(true));
});
it("the page: a stake in the lock of a market that will keep is told before the press too", async () => {
  h.stakes = [{ ...stake({ cash: 103n, unlock: 900n }), lock: { at: "free" }, keeps: true }]; h.waiting = willKeep;
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-may-end").textContent).toBe(END_MAY_COME));
});
it("a used-up stake of a market that will keep is not given up before that was said", async () => {
  h.stakes = [stake({ cash: 0n })]; h.waiting = willKeep;
  await expect(planBufferClose(ctx, at)).rejects.toThrow(GIVES_UP_LATER);
  expect((await planBufferClose(ctx, { ...at, told: true })).instructions).toEqual([]);
});
it("the page: a used-up stake in a market that will keep says what giving it up costs", async () => {
  h.stakes = [{ ...stake({ cash: 0n }), waiting: willKeep }];
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-used-up-keeps").textContent).toContain("gives that up"));
});
it("a used-up stake that still has a part of the fees leaves with no shares, and its receipt is closed", async () => {
  h.stakes = [stake({ cash: 0n })]; h.waiting = ended(8n);
  expect((await planBufferClose(ctx, at)).instructions.map(nameOf)).toEqual(["token account", "leave 0 0", expect.stringContaining("pool ")]);
});
it("the fees that wait cannot be paid out: the take is not built, because the program would refuse it", async () => {
  h.stakes = [stake({ unlock: 900n })]; h.waiting = ended(50n, 5n); h.payout = "none";
  await expect(planBufferTake(ctx, at)).rejects.toThrow(FEES_FIRST);
});
it("asking needs nothing in front: nothing goes into the buffer of this market any more", async () => {
  h.stakes = [stake()]; h.waiting = ended(50n, 5n); h.payout = front();
  expect((await planBufferAsk(ctx, at)).instructions.map(nameOf)).not.toContain("payout");
});
it("the sums count the part of the kept fees", () => {
  const s = stake({ cash: 100n, kept: 50n });
  expect(stakeNow(s)).toBe(150n * U);
  expect(askProblem(s, 150n * U)).toBeNull(); expect(askProblem(s, 151n * U)).toBe("You have $150.00 here.");
  expect(sharesFor(s, 75n * U)).toBe(50n * U); // half of the money and the fees is half of the shares
});
it("ask again is one transaction, cancel then request, and is refused when the request already pays all of it", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n, kept: 0n })];
  expect((await planBufferAgain(ctx, at)).instructions.map(nameOf)).toEqual(["cancel", expect.stringContaining("pool ")]);
  h.stakes = [stake({ cash: 100n, unlock: 900n, kept: 0n })];
  await expect(planBufferAgain(ctx, at)).rejects.toThrow(NOTHING_LEFT_OUT);
});
it("the page: an ended market with a gain after the request offers ask again, and the take shows both parts", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n, kept: 50n })]; h.waiting = ended(50n);
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-worth").textContent).toContain("$150.00"));
  expect(screen.getByTestId("buffer-take").textContent).toBe("Withdraw $150.00");
  expect(screen.getByTestId("buffer-fees").textContent).toContain("$50.00");
  expect(screen.getByTestId("buffer-ask-again").textContent).toContain("$3.00 came in after you asked");
  fireEvent.click(screen.getByTestId("buffer-again"));
  await waitFor(() => expect(h.sent).toEqual([["cancel", expect.stringContaining("pool ")]]));
});
it("an opening stake in its lock takes no part of the kept fees: it is not counted, and the part is named", async () => {
  h.waiting = ended(8n);
  const c = { conn: { getMultipleAccountsInfo: async () => [null] } } as never;
  const [s] = await asTheyPayNow(c, [{ ...stake(), lock: { at: "free" } } as never], () => {});
  expect(s!.atEnd).toBeUndefined();
  expect(s!.leftBehind).toBe(8n * U);
});
it("the page: says before the press what a stake in the lock leaves behind", async () => {
  h.stakes = [{ ...stake(), lock: { at: "free" }, leftBehind: 8n * U }];
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-lock-fees").textContent).toContain("cannot take its part, $8.00"));
});
it("the page: used up in the buffer, with fees left, is not said to be empty", async () => {
  h.stakes = [stake({ cash: 0n, kept: 8n })]; h.waiting = ended(8n);
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-row").getAttribute("data-state")).toBe("fees"));
  expect(screen.getByTestId("buffer-row").textContent).toContain("go to those who are still in");
  fireEvent.click(screen.getByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["token account", "leave 0 0", expect.stringContaining("pool ")]]));
  await waitFor(() => expect(leavingNow().map((t) => t.pays)).toContain(8n * U)); // money on its way, for the sum on the portfolio page
});
it("the page: of an ended market whose stakers' part is not read, it says so, offers to read again, and a press signs nothing before that was said", async () => {
  h.stakes = [{ ...stake({ cash: 103n, unlock: 900n }), keptUnread: { part: 8n * U } }]; h.waiting = { resolved: false, settled: true, fees: 0n, toBuffer: 0n, atMost: 0n, keptUnread: { part: 8n * U } };
  show();
  await waitFor(() => expect(screen.getByTestId("buffer-not-read").textContent).toContain("$8.00 as far as it is read. This cannot be fetched later."));
  expect(screen.getByTestId("buffer-read-again").textContent).toBe("Read again");
  fireEvent.click(screen.getByTestId("buffer-take"));
  await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toContain("Nothing was sent"));
  expect(h.sent).toEqual([]);
  await waitFor(() => expect((screen.getByTestId("buffer-take") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["token account", expect.stringContaining("pool ")]]));
});
it("the page: the same beside a stake in the lock and beside a used-up one", async () => {
  for (const s of [{ ...stake({ cash: 103n, unlock: 900n }), lock: { at: "free" }, keptUnread: {} }, { ...stake({ cash: 0n }), keptUnread: {} }]) {
    h.stakes = [s]; show();
    await waitFor(() => expect(screen.getByTestId("buffer-not-read").textContent).toContain("may stay behind. This cannot be fetched later."));
    cleanup(); await forget(() => true, undefined, { revalidate: false });
  }
});
it("Leave's accounts and bytes are the program's (percolator-lean companions/client/launcher.ts leave)", () => {
  const a = { cfg: key(), record: key(), percolator: key(), dex: key(), market: key(), splitPda: key(), mint: key(), dexVault: key(), tokenProgram: key(), insuranceModule: key(), bufPool: key(), receipt: key(), owner: key(), dest: key(), keptAt: key() };
  const ix = leaveIx(launcher, { ...a, shares: 7n, least: 3n });
  expect([...ix.data]).toEqual([10, 7, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]);
  expect(ix.keys.map((k) => k.pubkey)).toEqual(Object.values(a));
  expect(ix.keys.map((k) => (k.isSigner ? "s" : k.isWritable ? "w" : "r")).join("")).toBe("rwrrwrrwrrwwsww");
});
it("an ended market that keeps: the payout goes in front also where none of what waits goes into the buffer, because Leave is refused until all of it is split", async () => {
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.payout = front(); h.waiting = ended(50n, 5n);
  expect((await planBufferTake(ctx, at)).instructions.map(nameOf)).toEqual(["payout", "token account", expect.stringContaining("leave "), expect.stringContaining("pool ")]);
});
it("an ended market that keeps: a close that brings fees is not held back for what the accounts cost, one that brings none is", async () => {
  const priced = { ...(ctx as object), conn: { getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 2_575 } } as never;
  h.stakes = [stake({ cash: 0n })]; h.payout = { ...front(), opens: 2 }; h.waiting = ended(8n, 5n);
  expect((await planBufferClose(priced, at)).instructions.map(nameOf)).toEqual(["payout", "token account", "leave 0 0", expect.stringContaining("pool ")]);
  h.waiting = ended(0n, 5n);
  await expect(planBufferClose(priced, at)).rejects.toThrow("at your cost");
});
it("a partly withdrawn stake of an ended market that keeps: the portfolio's sum counts the kept fees of what stays", () => {
  const s = stake({ cash: 100n, kept: 50n });
  const t: Leaving = { owner: wallet.toBase58(), receipt: s.address.toBase58(), stake: s, pays: 90n * U, sentAt: 1_000 };
  const both = { at: 2_000, of: receiptsOf([t], [s]).join(), wallet: 90n * U, shares: new Map([[t.receipt, 40n * U]]) };
  expect(purseAndStakes([t], { value: [s], at: 1_500 }, { value: 0n, at: 1_500 }, both).stakes).toBe(60n * U);
});
/** one press of the take button, to its answer */
const pressTake = async () => {
  const button = await screen.findByTestId("buffer-take") as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  await waitFor(() => expect(button.disabled).toBe(false));
  return screen.getByTestId("buffer-said").textContent!;
};
it("the page: before the end of a market that will keep, the yes on waiting fees and the word on an end both hold, and more waiting is asked again", async () => {
  const runs = (fees: bigint) => ({ resolved: false, settled: false, fees: fees * U, toBuffer: 0n, atMost: (fees * U * 16n) / 100n, keeps: true });
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.payout = "none"; h.waiting = runs(5n);
  show();
  expect(await pressTake()).toContain(END_MAY_COME);
  expect(await pressTake()).toContain("$5.00 of fees wait in this market");
  h.waiting = runs(50n);
  expect(await pressTake()).toContain("$50.00 of fees wait in this market");
  expect(h.sent).toEqual([]);
  await pressTake();
  expect(h.sent).toEqual([["token account", expect.stringContaining("pool ")]]);
});
it("the page: in an ended market that is not read, the yes on waiting fees and the sum that stays behind both hold, and more of either is said again", async () => {
  const unread = (part: bigint) => ({ resolved: false, settled: true, fees: 5n * U, toBuffer: 0n, atMost: 800_000n, keptUnread: { part: part * U } });
  h.stakes = [stake({ cash: 103n, unlock: 900n })]; h.payout = "none"; h.waiting = unread(8n);
  show();
  expect(await pressTake()).toContain("$8.00 as far as it is read");
  expect(await pressTake()).toContain("$5.00 of fees wait in this market");
  h.waiting = unread(20n);
  expect(await pressTake()).toContain("$20.00 as far as it is read");
  expect(h.sent).toEqual([]);
  await pressTake();
  expect(h.sent).toEqual([["token account", expect.stringContaining("pool ")]]);
});
