// @vitest-environment node
/** A close asked for on the chain names the accounts that whoever fills it needs. The program reads three accounts of it: these stand behind them, read only, and the close goes without them when they can not be had at once. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";

const key = () => Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ proof: null as null | (() => Promise<unknown>), seat: null as unknown }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), feedProofOf: () => h.proof!() }));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<object>()), readSeat: async () => h.seat }));
import { planAskClose } from "@/lib/engine/addons/seat/plans";

const pool = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key() }, portfolio = key(), address = key(), wallet = key(), relayCfg = key(), feed = key();
const a = { ctx: { conn: {} } as never, pool: pool as never, wallet, worst: 7n };
beforeEach(() => { vi.useFakeTimers(); h.seat = { address, seat: { asked: false, forced: false, askSlot: 0n, ownSlot: 0n, askTime: 0n, askQty: 0n, portfolio, keys: [] } }; });
afterEach(() => { vi.useRealTimers(); });
const ask = async () => { const p = planAskClose(a); await vi.advanceTimersByTimeAsync(1_000); const { instructions } = await p; expect(instructions).toHaveLength(1); return instructions[0]!; };

it("names market, pool, portfolio, relay and price behind the three of the program: read only, nobody else signs, 5 x 33 bytes at most", async () => {
  h.proof = async () => ({ crank: {}, relayCfg, feed }); const ix = await ask(), [seat, cfg, who, ...more] = ix.keys;
  expect([seat, cfg, who].map((k) => k!.pubkey.toBase58())).toEqual([address, pool.cfg, wallet].map((k) => k.toBase58())); expect(more.map((k) => k.pubkey.toBase58())).toEqual([pool.market, pool.lpPortfolio, portfolio, relayCfg, feed].map((k) => k.toBase58()));
  expect(more.some((k) => k.isSigner || k.isWritable)).toBe(false);
  const size = (n: number) => { const tx = new Transaction({ feePayer: wallet, recentBlockhash: key().toBase58() }); tx.add({ ...ix, keys: ix.keys.slice(0, n) } as never); return tx.serializeMessage().length; }; expect(size(8) - size(3)).toBe(165);
});
it.each([["fails", () => Promise.reject(new Error("503"))], ["never answers", () => new Promise(() => undefined)], ["shows no relay", async () => ({ crank: {} })], ["shows nothing", async () => undefined]])("a lookup that %s: the same close with the three accounts, a second later at most", async (_, proof) => {
  h.proof = async () => ({ crank: {}, relayCfg, feed }); const full = await ask(); h.proof = proof; const ix = await ask(); expect(ix.keys).toEqual(full.keys.slice(0, 3)); expect(ix.data.equals(full.data)).toBe(true);
});
