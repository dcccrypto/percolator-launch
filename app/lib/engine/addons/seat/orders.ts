// Copy of percolator-lean companions/client/orders.ts (sha256 d4e12d0440bd9739), only the imports differ. It goes when the SDK has `companions.poolOrders`.
/**
 * Priced orders against a pool (RiskController ops 10 to 19, Companions/PoolOrders.lean, docs/pool-orders.md).
 * A trader's app signs an order; the price servers put their prices and signatures next to it and send one transaction.
 */
import { Ed25519Program, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { companions, refreshPortfolio } from "@percolator/lean";

const { deriveTakerRec, initRec } = companions.riskController;
type PoolKeys = companions.riskExit.PoolKeys;

const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
const words = (...x: bigint[]) => { const b = Buffer.alloc(8 * x.length); x.forEach((v, i) => b.writeBigUInt64LE(v, 8 * i)); return b; };
const head = (op: number, rest: Buffer = Buffer.alloc(0)) => { const b = Buffer.alloc(8); b[0] = op; return Buffer.concat([b, rest]); };

export const SEAT_SIZE = 320, KEYS = 4, SEAT_SEED = Buffer.from("seat"), ORDER_SIZE = 96, ORDER_TAG = Buffer.from("PLORDER1");
export const FRESH_SLOTS = 10n, ASK_DELAY = 3n, ASK_LIFE = 10n, PUSH_DELAY = 15n, PUSH_AGE = 60n, /** bps between the mark and a price, for openings */ ORDER_GAP = 100n;
export const OERR = { ordersOnly: 1040, badSeat: 1041, busy: 1042, badOrder: 1043, notTrader: 1044, usedUp: 1045, expired: 1046, badQuote: 1047, apart: 1048, worstPrice: 1049, far: 1050, full: 1051, notYet: 1052, notOrders: 1053, notHit: 1054 } as const;

export const deriveSeat = (program: PublicKey, rcfg: PublicKey, wallet: PublicKey) => PublicKey.findProgramAddressSync([SEAT_SEED, rcfg.toBuffer(), wallet.toBuffer()], program);

export type Pool = Omit<PoolKeys, "feedProof">;
export const ALL = (1n << 64n) - 1n, MAX_PRICE = 1_000_000_000_000n;
export type Order = { seat: PublicKey; /** the seat's next number (`seq`), or for a resting order a free one (`restFree`) */ seq: bigint; qty: bigint; worst: bigint; buys: boolean; reduceOnly?: boolean; madeSlot: bigint; lastSlot: bigint;
  /** lives long and has a number of its own, so other trades of the seat do not end it: a limit, a stop loss, a take profit */ resting?: boolean;
  /** fills only when all signed prices are at or below this price, or at or above it (`above`) */ trigger?: bigint; above?: boolean };
/** slots that an ordinary order may live */
export const MOST_SLOTS = 50n, /** resting numbers have this bit */ REST_BIT = 1n << 63n;

/** the 96 bytes that the trader's key signs */
export function orderMessage(o: Order): Buffer {
  const bad = (why: string): never => { throw new RangeError(`order: ${why}`); };
  if (o.worst <= 0n) bad("say the worst price"); if (o.qty <= 0n || o.qty > ALL) bad("quantity"); if (o.qty === ALL && !o.reduceOnly) bad("\"all of it\" is for reduce-only orders");
  if (o.madeSlot < 0n || o.lastSlot < o.madeSlot) bad("it ends before it begins"); if (!o.resting && o.lastSlot - o.madeSlot > MOST_SLOTS) bad("it lives longer than 50 slots: no server takes it");
  const t = o.trigger ?? 0n; if (t < 0n || t > MAX_PRICE) bad("trigger"); if (o.above && t === 0n) bad("a direction without a trigger"); if (((o.seq & REST_BIT) !== 0n) !== !!o.resting) bad("this number is for the other kind of order");
  return Buffer.concat([ORDER_TAG, o.seat.toBuffer(), words(o.seq, o.qty, o.worst, (o.buys ? 1n : 0n) | (o.reduceOnly ? 2n : 0n) | (o.resting ? 4n : 0n) | (o.above ? 8n : 0n), o.madeSlot, o.lastSlot, t)]);
}
export function parseOrder(b: Buffer): Order {
  if (b.length !== ORDER_SIZE || !b.subarray(0, 8).equals(ORDER_TAG)) throw new Error("order: not one of ours");
  const u = (i: number) => b.readBigUInt64LE(i), f = u(64); if (f > 15n) throw new Error("order: flags");
  return { seat: new PublicKey(b.subarray(8, 40)), seq: u(40), qty: u(48), worst: u(56), buys: (f & 1n) === 1n, reduceOnly: (f & 2n) === 2n, madeSlot: u(72), lastSlot: u(80), ...(f & 4n ? { resting: true } : {}), ...(u(88) ? { trigger: u(88), above: (f & 8n) !== 0n } : {}) };
}
/** the Ed25519 instruction; it must be the first of the transaction */
export const orderIx = (key: PublicKey, signature: Uint8Array, o: Order) => Ed25519Program.createInstructionWithPublicKey({ publicKey: key.toBytes(), message: orderMessage(o), signature });
export const signOrderIx = (key: Keypair, o: Order) => Ed25519Program.createInstructionWithPrivateKey({ privateKey: key.secretKey, message: orderMessage(o) });

/** Three instructions that make the empty account of a seat; `payer` pays its rent. */
export function prepareSeatIxs(p: Pool, a: { wallet: PublicKey; payer: PublicKey; lamports: number }) {
  const [seat] = deriveSeat(p.program, p.cfg, a.wallet);
  const step = () => new TransactionInstruction({ programId: p.program, data: Buffer.from([10]), keys: [w(seat), r(p.cfg), r(a.wallet), r(SystemProgram.programId)] });
  return [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: seat, lamports: a.lamports }), step(), step()];
}
/** `portfolio`: a new Core account, it signs. `key`: may trade until slot `keyEnd`, never withdraw. */
export const openSeat = (p: Pool, a: { wallet: PublicKey; portfolio: PublicKey; key?: PublicKey; keyEnd?: bigint }) => new TransactionInstruction({ programId: p.program,
  data: head(11, Buffer.concat([words(a.keyEnd ?? 0n), (a.key ?? PublicKey.default).toBuffer()])),
  keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), r(a.wallet, true), r(p.percolator), r(p.dex), w(a.portfolio, true)] });
export const seatRecord = (p: Pool, a: { payer: PublicKey; portfolio: PublicKey }) => initRec(p.program, { cfg: p.cfg, payer: a.payer, takerPortfolio: a.portfolio });
/** `place` 0 to 3, one for each device; without `key` the place is empty again and that device can no longer trade */
export const setKey = (p: Pool, a: { wallet: PublicKey; place: number; key?: PublicKey; keyEnd?: bigint }) => { const data = head(12, Buffer.concat([words(a.keyEnd ?? 0n), (a.key ?? PublicKey.default).toBuffer()])); if (!Number.isInteger(a.place) || a.place < 0 || a.place >= KEYS) throw new RangeError("setKey: place"); data[1] = a.place;
  return new TransactionInstruction({ programId: p.program, data, keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), r(a.wallet, true)] }); };
/** Money out, only by the wallet. `holds`: the seat has a position, so Core wants the portfolio fresh first. */
export function seatWithdraw(p: Pool, a: { wallet: PublicKey; portfolio: PublicKey; holds: boolean; dest: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; amount: bigint }): TransactionInstruction[] {
  if (a.amount <= 0n) throw new RangeError("withdraw: amount");
  return [...(a.holds ? [fresh(p, a.portfolio)] : []), new TransactionInstruction({ programId: p.program,
    data: head(13, words(a.amount)), keys: [r(p.cfg), w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(a.wallet, true), r(p.percolator), r(p.dex), w(a.portfolio), w(a.dest), r(a.mint), w(a.vault), r(a.tokenProgram), r(p.market)] })];
}
/** Core Refresh of a portfolio that holds a position in this market and in no other */
export const fresh = (p: Pool, portfolio: PublicKey) => refreshPortfolio(p.percolator, { dex: p.dex, portfolio, markets: [p.market] });

const fillKeys = (p: Pool, seat: PublicKey, portfolio: PublicKey) => [w(p.cfg), r(p.percolator), r(p.dex), w(p.market), w(p.lpPortfolio), r(p.rcPda), w(portfolio), w(seat), w(deriveTakerRec(p.program, p.cfg, portfolio)[0])];
export type Quote = { keyIdx: number; key: PublicKey; price: bigint };
/** `quotes` in rising order of `keyIdx`; every key signs the transaction. `capUsd`: the most open interest a side may have after an opening. */
export function fastFill(p: Pool, a: { seat: PublicKey; portfolio: PublicKey; relayCfg: PublicKey; relayRoot: PublicKey; pusherSet: PublicKey; quotes: Quote[]; capUsd: bigint; seenSlot: bigint }) {
  if (a.quotes.length < 2 || a.quotes.length > 3) throw new RangeError("fill: two or three prices");
  a.quotes.forEach((q, i) => { if (!Number.isInteger(q.keyIdx) || q.keyIdx < 0 || q.keyIdx > 255 || (i > 0 && q.keyIdx <= a.quotes[i - 1].keyIdx)) throw new RangeError("fill: keys in rising order"); });
  const d = Buffer.alloc(48); d[0] = 14; a.quotes.forEach((q, i) => { d[1 + i] = q.keyIdx; d.writeBigUInt64LE(q.price, 8 + 8 * i); }); d.writeBigUInt64LE(a.capUsd, 32); d.writeBigUInt64LE(a.seenSlot, 40);
  return new TransactionInstruction({ programId: p.program, data: d, keys: [...fillKeys(p, a.seat, a.portfolio), r(a.relayCfg), r(a.relayRoot), r(a.pusherSet), r(SYSVAR_INSTRUCTIONS_PUBKEY), ...a.quotes.map((q) => r(q.key, true))] });
}
export const askClose = (p: Pool, a: { seat: PublicKey; signer: PublicKey; qty: bigint; worst?: bigint }) => new TransactionInstruction({ programId: p.program, data: head(15, words(a.qty, a.worst ?? 0n)), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
/** `price`: a Pyth price account with the first update of the right second, or the market's PushFeed feed */
export const settleClose = (p: Pool, a: { seat: PublicKey; portfolio: PublicKey; relayCfg: PublicKey; price: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([16]), keys: [...fillKeys(p, a.seat, a.portfolio), r(a.relayCfg), r(a.price)] });
export const dropClose = (p: Pool, a: { seat: PublicKey; signer: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([17]), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
/** A seat takes over (a part of) a position whose margin is too small. Before it: Core Refresh of both portfolios. */
export const seatTakeover = (p: Pool, a: { seat: PublicKey; portfolio: PublicKey; signer: PublicKey; loser: PublicKey; qty: bigint }) => new TransactionInstruction({ programId: p.program, data: head(18, words(a.qty)),
  keys: [w(p.cfg), r(p.percolator), r(p.dex), w(p.market), w(a.loser), w(deriveTakerRec(p.program, p.cfg, a.loser)[0]), w(a.portfolio), w(a.seat), w(deriveTakerRec(p.program, p.cfg, a.portfolio)[0]), r(a.signer, true)] });
/** the empty seat and its portfolio go, their lamports come back to the wallet */
export const closeSeat = (p: Pool, a: { wallet: PublicKey; portfolio: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([19]), keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), w(a.wallet, true), r(p.percolator), w(a.portfolio)] });

export type Seat = { bump: number; asked: boolean; seq: bigint; wallet: PublicKey; rcfg: PublicKey; portfolio: PublicKey; askQty: bigint; askWorst: bigint; askSlot: bigint; askTime: bigint; /** the 64 numbers of resting orders that are valid now begin here; bit i of restUsed: filled or cancelled */ restBase: bigint; restUsed: bigint; keys: { place: number; key: PublicKey; end: bigint }[] };
/** The seat of `wallet` in this pool, out of an account as an RPC node gives it: program, address and pool are checked. */
export function parseSeat(p: Pool, wallet: PublicKey, address: PublicKey, a: { owner: PublicKey; data: Buffer | Uint8Array }): Seat {
  const s = seatFields(p.program, a);
  if (!s.wallet.equals(wallet) || !s.rcfg.equals(p.cfg) || !address.equals(deriveSeat(p.program, p.cfg, wallet)[0])) throw new Error("this seat belongs to another wallet or pool");
  return s;
}
/** Any seat of this program, for programs that serve many. */
export function seatFields(program: PublicKey, a: { owner: PublicKey; data: Buffer | Uint8Array }): Seat {
  const b = Buffer.from(a.data);
  if (!a.owner.equals(program) || b.length !== SEAT_SIZE || b.readUInt32LE(0) !== 0x54534c50 || b[5] !== 1 || b[6] > 1) throw new Error("not a seat");
  const k = (i: number) => new PublicKey(b.subarray(i, i + 32)), u = (i: number) => b.readBigUInt64LE(i);
  return { bump: b[4], asked: b[6] === 1, seq: u(8), wallet: k(16), rcfg: k(48), portfolio: k(80), askQty: u(112), askWorst: u(120), askSlot: u(128), askTime: u(136), restBase: u(304), restUsed: u(312),
    keys: [0, 1, 2, 3].map((i) => ({ place: i, key: k(144 + 40 * i), end: u(176 + 40 * i) })).filter((x) => !x.key.equals(PublicKey.default)) };
}
/** the free numbers for resting orders; `mine`: orders that this device has signed and that are still open count as taken. None left: `cancelResting` with "all" */
export const restFree = (s: Pick<Seat, "restBase" | "restUsed">, mine: readonly bigint[] = []) => Array.from({ length: 64 }, (_, i) => s.restBase + BigInt(i)).filter((n, i) => !((s.restUsed >> BigInt(i)) & 1n) && !mine.includes(n));
/** is this resting order still open on chain (neither filled nor cancelled)? */
export const restOpen = (s: Pick<Seat, "restBase" | "restUsed">, n: bigint) => n >= s.restBase && n < s.restBase + 64n && !((s.restUsed >> (n - s.restBase)) & 1n);
/** ends resting orders, by the wallet or a trading key; "all" also begins the next 64 numbers */
export function cancelResting(p: Pool, a: { seat: PublicKey; signer: PublicKey; restBase: bigint; which: "all" | readonly bigint[] }) {
  let m = ALL; if (a.which !== "all") { m = 0n; for (const n of a.which) { if (n < a.restBase || n >= a.restBase + 64n) throw new RangeError("cancel: this number is over"); m |= 1n << (n - a.restBase); } if (m === 0n || m === ALL) throw new RangeError("cancel: none, or say \"all\""); }
  return new TransactionInstruction({ programId: p.program, data: head(20, words(m)), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
}
/** may this key trade for the seat now? */
export const mayTrade = (s: Seat, key: PublicKey, slot: bigint) => s.wallet.equals(key) || s.keys.some((x) => x.key.equals(key) && slot <= x.end);
/** the fill in the log of a transaction: `log64(170, number, price, quantity, 1 = a close of what was opened here)` */
export function fillEvent(logs: readonly string[]): { seq: bigint; px: bigint; qty: bigint; exit: boolean } | null {
  for (const l of logs) { const m = /^Program log: 0xaa, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)$/.exec(l); if (m) return { seq: BigInt(m[1]), px: BigInt(m[2]), qty: BigInt(m[3]), exit: BigInt(m[4]) === 1n }; }
  return null;
}
