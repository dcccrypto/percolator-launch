// @vitest-environment node
/** A stake behind the payout of the waiting fees: the fewest shares it accepts are counted on the fund as that payout leaves it. The SDK's own quote, with the chain's answers made by hand. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, TransactionInstruction } from "@solana/web3.js";

const h = vi.hoisted(() => ({ waiting: null as unknown, payout: true, accounts: 0, node: "answers", named: [] as (bigint | undefined)[] }));
const key = () => Keypair.generate().publicKey, U = 1_000_000n;
/** $200 behind 200 shares */
const pool = { market: key(), marketId: 1n, cash: 200n * U, money: 200n * U, pool: { totalShares: 200n * U }, withdrawDelaySlots: 150n, cooldownSlots: 0n, closed: null };
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()),
  readPool: async () => { if (h.node === "refuses") throw new Error("429 Too Many Requests"); if (h.node === "silent") return new Promise(() => {}); return { pool, read: { account: () => null } }; },
  poolDepositIxs: async (_c: unknown, _k: unknown, a: { minShares?: bigint }) => { h.named.push(a.minShares); return [new TransactionInstruction({ programId: pool.market, keys: [], data: Buffer.from(String(a.minShares ?? "")) })]; } }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => h.waiting,
  planPayoutFirst: async () => (h.payout ? { label: "pay", signers: [], instructions: [new TransactionInstruction({ programId: key(), keys: Array.from({ length: h.accounts }, () => ({ pubkey: key(), isSigner: false, isWritable: true })), data: Buffer.from([2]) })] } : null) }));
import { quoteDeposit } from "@percolator/lean";
import { planBufferAdd } from "@/lib/engine/addons/buffer";

const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key(), quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key() }) } } } as never;
const press = (alone = false) => planBufferAdd(ctx, { market: pool.market, owner: key(), amount: 10n * U, receipt: key() }, alone);
const named = (p: Awaited<ReturnType<typeof press>>) => p.instructions.at(-1)!.data.toString();
/** what the fund gives for $10 once `add` more is in it, less the 1 % a quote leaves */
const least = (add: bigint) => quoteDeposit({ ...pool, cash: pool.cash + add, money: pool.money + add } as never, 10n * U).minShares;
const waits = (o: object = {}) => ({ resolved: false, settled: false, fees: 100n * U, toBuffer: 16n * U, atMost: 16n * U, ...o });
beforeEach(() => { h.waiting = waits(); h.payout = true; h.accounts = 0; h.node = "answers"; h.named = []; });

it("behind the payout: the fund's part of the waiting fees is counted into the price", async () => {
  const p = await press();
  expect(p.instructions).toHaveLength(2); expect(named(p)).toBe(String(least(16n * U)));
  expect(least(16n * U)).toBeLessThan((10n * U * 200n) / 216n); // fewer than the fund as the payout leaves it gives
});
it("which Launcher pays was not read: the larger part is counted", async () => {
  h.waiting = waits({ toBuffer: 0n, unread: true, unreadPart: true });
  expect(named(await press())).toBe(String(least(16n * U)));
});
it.each([["nothing waits", waits({ fees: 0n, toBuffer: 0n, atMost: 0n })], ["the fund gets no part", waits({ toBuffer: 0n })], ["no such market", null]])("%s: the quote of the fund as it stands", async (_, w) => {
  h.waiting = w;
  expect(named(await press())).toBe("");
});
it.each(["alone", "no payout", "too large for one transaction"])("%s, so nothing is in front: the quote of the fund as it stands", async (why) => {
  h.payout = why !== "no payout"; h.accounts = why === "too large for one transaction" ? 40 : 0;
  const p = await press(why === "alone");
  expect(p.instructions).toHaveLength(1); expect(named(p)).toBe("");
});
it("the node refuses the fund's read: the press goes on with the quote of the fund as it stands", async () => {
  h.node = "refuses";
  expect(named(await press())).toBe("");
});
it("the node is silent on the fund's read: the press goes on after 8 seconds", async () => {
  vi.useFakeTimers();
  try { h.node = "silent"; const p = press(); await vi.advanceTimersByTimeAsync(8_000); expect(named(await p)).toBe(""); } finally { vi.useRealTimers(); }
});
