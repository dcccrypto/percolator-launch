// @vitest-environment happy-dom
/** The seat's history reads, through web3.js, from a node that answers as devnet did: a transaction above the version asked for is refused (-32015). `tx-v1-devnet.json` is one version 1 answer and that refusal, recorded on devnet. */
import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { Connection, Ed25519Program, Keypair, type PublicKey } from "@solana/web3.js";
import { closedUnder, fillIn, fillOf, lookBack, seatEntry, whoUsed } from "@/lib/engine/addons/seat/entry";
import { orderMessage } from "@/lib/engine/addons/seat/orders";
import type { SeatView } from "@/lib/engine/addons/seat/read";
import recorded from "../../fixtures/tx-v1-devnet.json";

const k = () => Keypair.generate().publicKey;
const program = k(), core = k(), owner = k(), other = k(), portfolio = k();
const first8 = (x: PublicKey) => `0x${x.toBuffer().readBigUInt64LE(0).toString(16)}`;
const said = (...lines: string[]) => [`Program ${program.toBase58()} invoke [1]`, ...lines, `Program ${program.toBase58()} success`];
const view = (address: PublicKey, seq: bigint, held: bigint) => ({ address, seat: { seq, portfolio, wallet: owner }, account: { positions: held ? [{ side: "long", size: held, notional: 7n }] : [] }, at: 1 }) as unknown as SeatView;

interface Tx { version: number; result: unknown }
type Ix = { programIdIndex: number; accounts: number[]; data: string };
/** the recorded answer with another signer, other accounts, instructions and log lines */
function answer(version: number, signer: PublicKey, keys: PublicKey[], instructions: Ix[], logs: string[]): Tx {
  const r = structuredClone(recorded.result);
  r.transaction.message = { ...r.transaction.message, accountKeys: [signer, ...keys].map((x) => x.toBase58()), header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 }, instructions: instructions as never };
  r.meta.logMessages = logs;
  r.meta.innerInstructions = [];
  return { version, result: { ...r, version } };
}
const ix = (programIdIndex: number, accounts: number[], data: number[] | Buffer): Ix => ({ programIdIndex, accounts, data: bs58.encode(Uint8Array.from(data)) });
/** a transaction with the account among its keys and no instruction of the program */
const names = (account: PublicKey, version = 1) => answer(version, other, [account, k()], [ix(2, [1], [9])], []);
const fill = (seat: PublicKey, seq: bigint, px: bigint, qty: bigint, version = 1) => answer(version, other, [Ed25519Program.programId, program, seat],
  [ix(1, [], Buffer.concat([Buffer.alloc(112), orderMessage({ seat, seq, qty, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n })])), ix(2, [3], [14])], said(`Program log: 0xaa, 0x${seq.toString(16)}, 0x${px.toString(16)}, 0x${qty.toString(16)}, 0x0`));
const closed = (seat: PublicKey, version = 1) => answer(version, other, [program, seat], [ix(1, [2], [22])], said(`Program log: 0xac, 0x1, 0x64, 0x7, ${first8(portfolio)}`));

/** `lists`: what the node names for an account, the newest first */
function node(lists: [PublicKey, Tx[]][], fails?: { code: number; message: string }) {
  const bySig = new Map<string, Tx>(), byAccount = new Map<string, string[]>(), asked: unknown[] = [];
  for (const [account, txs] of lists) byAccount.set(account.toBase58(), txs.map((t) => { const s = `s${bySig.size}`; bySig.set(s, t); return s; }));
  const conn = new Connection("http://127.0.0.1:1", { fetch: (async (_url: unknown, init: { body: string }) => {
    const { id, method, params } = JSON.parse(init.body) as { id: string; method: string; params: [string, { maxSupportedTransactionVersion?: number }] };
    const reply = (body: object) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { status: 200 });
    if (method === "getSignaturesForAddress") return reply({ result: (byAccount.get(params[0]) ?? []).map((signature) => ({ signature, slot: 5, err: null, memo: null, blockTime: null })) });
    const tx = bySig.get(params[0]), max = params[1].maxSupportedTransactionVersion;
    asked.push(max);
    if (fails) return reply({ error: fails });
    if (!tx) return reply({ result: null });
    if (max === undefined || max < tx.version) return reply({ error: recorded.refusedAt0 });
    return reply({ result: tx.result });
  }) as never });
  return { conn, asked, sig: (account: PublicKey, i: number) => byAccount.get(account.toBase58())![i]! };
}

describe("a version 1 transaction in the seat's history", () => {
  it("the answer as devnet gave it is read", async () => {
    const seat = k(), n = node([[seat, [{ version: 1, result: recorded.result }]]]);
    expect(await fillIn(n.conn, n.sig(seat, 0), seat, program)).toEqual({ others: 0 });
    expect(n.asked).toEqual([1]);
  });
  it("its fill is read, and gives the entry price", async () => {
    const seat = k(), n = node([[seat, [names(seat), fill(seat, 7n, 300n, 10n)]]]);
    expect(await fillIn(n.conn, n.sig(seat, 1), seat, program)).toMatchObject({ seq: 7n, px: 300n, qty: 10n, buys: true });
    expect(await lookBack(n.conn, program, view(seat, 8n, 10n))).toBe(true);
    expect(seatEntry(view(seat, 8n, 10n))).toBe(300n);
  });
  it("a close by somebody else is found behind it, and in it", async () => {
    const seat = k();
    expect(await closedUnder(node([[seat, [names(seat), closed(seat)]]]).conn, program, view(seat, 8n, 0n))).toMatchObject({ broke: false, px: 100n, qty: 7n });
  });
  it("Core's closing of an account that owes more than it has is read from it", async () => {
    const seat = k(), broke = answer(1, other, [core, k(), portfolio], [ix(1, [2, 3], [12])], []);
    expect(await closedUnder(node([[seat, []], [portfolio, [broke]]]).conn, program, view(seat, 8n, 0n), core)).toMatchObject({ broke: true });
  });
});

describe("a transaction the node does not give at version 1", () => {
  it("newer than what tells of a close: not known", async () => {
    const seat = k();
    expect(await closedUnder(node([[seat, [names(seat, 2), closed(seat)]]]).conn, program, view(seat, 8n, 0n))).toBeNull();
    expect(await closedUnder(node([[seat, []], [portfolio, [names(portfolio, 2)]]]).conn, program, view(seat, 8n, 0n), core)).toBeNull();
  });
  it("older than what tells of a close, in the same group of reads: the close is found", async () => {
    const seat = k();
    expect(await closedUnder(node([[seat, [names(seat), closed(seat), names(seat, 2)]]]).conn, program, view(seat, 8n, 0n))).toMatchObject({ px: 100n, qty: 7n });
  });
  it("older than the opening of the position: the entry price is the same", async () => {
    const seat = k(), n = node([[seat, [fill(seat, 7n, 300n, 10n), names(seat, 2)]]]);
    expect(await lookBack(n.conn, program, view(seat, 8n, 10n))).toBe(true);
    expect(seatEntry(view(seat, 8n, 10n))).toBe(300n);
  });
  it("before the opening is reached: no entry price, since it can be a part closed without a number", async () => {
    const seat = k(), n = node([[seat, [names(seat, 2), fill(seat, 7n, 300n, 10n)]]]);
    expect(await lookBack(n.conn, program, view(seat, 8n, 10n))).toBe(false);
    expect(seatEntry(view(seat, 8n, 10n))).toBeNull();
  });
  it("an order's fill: found past it; who used the number is not known when the number is not accounted for", async () => {
    const seat = k(), o = { seat, seq: 7n, qty: 10n, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n }, n = node([[seat, [names(seat, 2), fill(seat, 7n, 300n, 10n)]]]);
    expect(await fillOf(n.conn, o, program)).toMatchObject({ px: 300n, qty: 10n });
    expect(await whoUsed(n.conn, { ...o, worst: 2n }, program, portfolio, 8n, 5n)).toBeNull();
  });
});

describe("any other failed read", () => {
  it("is thrown, so that it is asked again", async () => {
    const seat = k(), n = node([[seat, [closed(seat)]]], { code: -32005, message: "Node is unhealthy" });
    await expect(closedUnder(n.conn, program, view(seat, 8n, 0n))).rejects.toThrow("Node is unhealthy");
    await expect(fillIn(n.conn, n.sig(seat, 0), seat, program)).rejects.toThrow("Node is unhealthy");
  });
  it("is thrown by the look for the entry price too, once the sum gets to it", async () => {
    const seat = k(), n = node([[seat, [fill(seat, 7n, 300n, 10n)]]], { code: -32005, message: "Node is unhealthy" });
    await expect(lookBack(n.conn, program, view(seat, 8n, 10n))).rejects.toThrow("Node is unhealthy");
  });
});
