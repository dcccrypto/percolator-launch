// @vitest-environment happy-dom
/** The ways out of a loss buffer since program update 1, with the chain's answers made by hand: no limit in a resolved market, the waiting fees paid out in front, and what the panel offers meanwhile. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[][], waiting: null as unknown, payout: null as unknown, refuse: 0 }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0], read: { account: () => null } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [], poolCloseIxs: async () => [], poolDepositIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => h.waiting, planPayoutFirst: async () => { if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
/** what each send carried, by the program data of its instructions; `refuse`: so many sends are refused with 909, as when somebody else has just paid the fees out */
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => { const p = await plan(); h.sent.push(p.instructions.map((ix) => (ix.programId.equals(payer) ? "payout" : "step"))); if (h.refuse) { h.refuse--; throw new Error("custom program error: 0x38d"); } return { signature: "s" }; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { planBufferAdd, planBufferAsk, planBufferClose, planBufferTake, planLockedAsk, planLockedTake } from "@/lib/engine/addons/buffer";
import { FEE_ACCOUNT_SILENT } from "@/lib/engine/addons/launcher/fee-account";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const front = (accounts = 0) => ({ label: "claim your fees", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: Array.from({ length: accounts }, () => ({ pubkey: key(), isSigner: false, isWritable: true })), data: Buffer.from([2]) })] });
/** `cash` dollars behind 100 shares, all the wallet's */
const stake = (o: { cash?: bigint; unlock?: bigint; most?: bigint } = {}): StakeView => {
  const cash = (o.cash ?? 100n) * U, shares = 100n * U;
  return { address: key(), receipt: { shares }, pool: { address: key(), market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash, money: cash, pool: { totalShares: shares, dex }, closed: cash ? null : "the pool has lost everything" }, worth: cash, cooldownUntil: 0n, request: o.unlock === undefined ? null : { shares, most: (o.most ?? 100n) * U, unlockSlot: o.unlock } } as never;
};
const at = { receipt: key(), owner: wallet };
const show = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.sent = []; h.waiting = null; h.payout = null; h.refuse = 0; }); afterEach(cleanup);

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
it.each([["ask", () => planBufferAsk(ctx, at)], ["take", () => planBufferTake(ctx, at)], ["close", () => planBufferClose(ctx, at)]] as const)("%s: the node does not answer for the creator's account: nothing is built, press again", async (name, plan) => {
  h.stakes = [stake({ ...(name === "take" ? { unlock: 900n } : {}), ...(name === "close" ? { cash: 0n } : {}) })]; h.payout = new Error(FEE_ACCOUNT_SILENT); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  await expect(plan()).rejects.toThrow(FEE_ACCOUNT_SILENT);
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
it.each([["ask", () => planLockedAsk(locking, at)], ["take", () => planLockedTake(locking, at)]] as const)("an opening stake, %s: the waiting fees are paid out in front, and not when nothing waits", async (name, plan) => {
  h.stakes = [stake(name === "take" ? { unlock: 900n } : {})]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U };
  expect((await plan()).instructions[0]!.programId).toEqual(payer);
  h.waiting = { resolved: false, fees: 0n, toBuffer: 0n };
  expect((await plan()).instructions.some((ix) => ix.programId.equals(payer))).toBe(false);
});
it("an opening stake, somebody else paid out first: the press sends the step once more, alone", async () => {
  h.stakes = [{ ...stake({ unlock: 900n }), lock: { at: "free", end: null, amount: 100n * U } }]; h.payout = front(); h.waiting = { resolved: false, fees: 5n * U, toBuffer: U }; h.refuse = 1;
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={locking} wallet={wallet} market={market} /></SWRConfig>);
  fireEvent.click(await screen.findByTestId("buffer-take"));
  await waitFor(() => expect(h.sent).toEqual([["payout", "step", "step"], ["step", "step"]]));
});
