/**
 * The part of Companions.PushFeed the registrar needs (ported from the companions client; layouts mirror Companions/PushFeed.lean, layout 2): InitFeed, the 576 B
 * feed record, the feed-log address and the two transactions (create a feed, wake a feed). No I/O.
 *
 * The feed-log address is named as an EXTRA read-only account of an instruction that ignores surplus accounts (InitFeed requires `n >= 4`; the System
 * program takes its first two). It cannot be a memo account: SPL Memo requires every account passed to it to sign, and nobody can sign for a PDA.
 */
import { createHash } from "node:crypto";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { readU64LE, writeU64LE } from "@/lib/u64le";
import { expandUserPolicy, FEED_LOG_SEED, MEMO_PROGRAM, memoText, type FeedEvent, type WakeEvent } from "./user-policy";

export const FEED_SIZE = 576;
/** the first bytes of a feed account of this layout */
export const FEED_MAGIC = "PFR2";
const ROOT_SEED = Buffer.from("pfrt");

/** JCS (RFC 8785) for the JSON subset a policy uses; byte for byte what the pusher hashes. */
export function jcs(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(jcs).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + jcs(o[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}
export const policyHash = (e: FeedEvent): Buffer => createHash("sha256").update(jcs(expandUserPolicy(e)), "utf8").digest();

export const deriveRoot = (prog: PublicKey): PublicKey => PublicKey.findProgramAddressSync([ROOT_SEED], prog)[0];
export const deriveFeedLog = (prog: PublicKey, set: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from(FEED_LOG_SEED), set.toBuffer()], prog)[0];

export interface FeedRecord { publishSlot: bigint; unitExp: number; set: PublicKey; /** hex. Text, not bytes: web3.js may hand out the npm Buffer, and its equals() throws on a Node one */ policyHash: string;
  /** the price a market follows (quote atoms per unit, 0 = none yet) */ limPrice: bigint; /** the most open interest in which new positions are taken, quote atoms */ capUsd: bigint }
/** null = not an initialised PushFeed feed. The caller checks the account OWNER. */
export function parseFeed(b: Buffer): FeedRecord | null {
  if (b.length !== FEED_SIZE || b.toString("latin1", 0, 4) !== FEED_MAGIC || b.toString("latin1", 32, 36) !== "PFDA") return null;
  return { publishSlot: readU64LE(b, 24), unitExp: b.readInt8(38), set: new PublicKey(b.subarray(40, 72)), policyHash: b.toString("hex", 72, 104), limPrice: readU64LE(b, 512), capUsd: readU64LE(b, 528) };
}

const memoIx = (text: string): TransactionInstruction => new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(text, "utf8") });

/**
 * Start tickets: every transaction that starts a feed also allocates one byte at an address made from the admin key, the set, the hour and a number below the hourly
 * limit. The System program allocates an address once, and only with the admin's signature, so the chain itself refuses a second start on the same ticket, whichever
 * server sent it. A wake also allocates two marks, which is how other servers see it: one for the feed and the 5 minutes (it is not woken twice), and the first one in an
 * hour one for the feed and the hour (it holds its place as long as the pushers keep it). Lamports sent there by a stranger change nothing.
 */
export const TICKET_SIZE = 1;
export const seedAddress = (admin: PublicKey, seed: string): PublicKey =>
  new PublicKey(createHash("sha256").update(admin.toBuffer()).update(seed, "utf8").update(SystemProgram.programId.toBuffer()).digest());
const ticketSeed = (set: PublicKey, hour: number, n: number): string => `${set.toBase58().slice(0, 8)}:${hour}:${n}`;
const markSeed = (feed: PublicKey, bucket: number): string => `w:${feed.toBase58().slice(0, 16)}:${bucket}`;
const hourSeed = (feed: PublicKey, hour: number): string => `h:${feed.toBase58().slice(0, 16)}:${hour}`;
/** `caller` = a short hash of who asked, never the address itself */
const callerSeed = (caller: string, hour: number): string => `c:${caller}:${hour}`;
export const deriveCallerMark = (admin: PublicKey, caller: string, hour: number): PublicKey => seedAddress(admin, callerSeed(caller, hour));
export const deriveTicket = (admin: PublicKey, set: PublicKey, hour: number, n: number): PublicKey => seedAddress(admin, ticketSeed(set, hour, n));
export const deriveWakeMark = (admin: PublicKey, feed: PublicKey, bucket: number): PublicKey => seedAddress(admin, markSeed(feed, bucket));
export const deriveHourMark = (admin: PublicKey, feed: PublicKey, hour: number): PublicKey => seedAddress(admin, hourSeed(feed, hour));
/** `rentLamports` = the rent of TICKET_SIZE bytes */
export interface Ticket { hour: number; n: number; rentLamports: number }
export const allocateOnce = (admin: PublicKey, seed: string, rentLamports: number): TransactionInstruction[] => {
  const at = seedAddress(admin, seed);
  return [
    SystemProgram.allocate({ accountPubkey: at, basePubkey: admin, seed, space: TICKET_SIZE, programId: SystemProgram.programId }),
    SystemProgram.transfer({ fromPubkey: admin, toPubkey: at, lamports: rentLamports }),
  ];
};
/** taken = a transaction allocated it; lamports alone do not count */
export const isAllocated = (a: { data: { length: number } } | null | undefined): boolean => !!a && a.data.length > 0;

export interface CreateArgs { ticket: Ticket; program: PublicKey; set: PublicKey; admin: PublicKey; feed: Keypair; event: FeedEvent; /** quote atoms */ capUsd: bigint }
/**
 * Make the feed account + take the ticket + InitFeed + memo, atomically. Signers: admin (fee payer), then the feed key. The rent is NOT in here: whoever wants the feed has
 * sent it to the address before (see registrar.ts), and an address without it fails as a whole. So starting feeds never spends more of the admin's SOL than a ticket and a fee.
 */
export function createFeedTx(a: CreateArgs): Transaction {
  const feed = a.feed.publicKey;
  const data = Buffer.alloc(48); data[0] = 2; data.writeInt8(a.event.u, 1); policyHash(a.event).copy(data, 8); writeU64LE(data, a.capUsd, 40);
  const tx = new Transaction();
  tx.feePayer = a.admin;
  return tx.add(
    SystemProgram.allocate({ accountPubkey: feed, space: FEED_SIZE }), SystemProgram.assign({ accountPubkey: feed, programId: a.program }),
    ...allocateOnce(a.admin, ticketSeed(a.set, a.ticket.hour, a.ticket.n), a.ticket.rentLamports),
    new TransactionInstruction({ programId: a.program, data, keys: [
      { pubkey: feed, isSigner: false, isWritable: true }, { pubkey: a.set, isSigner: false, isWritable: false },
      { pubkey: deriveRoot(a.program), isSigner: false, isWritable: true }, { pubkey: a.admin, isSigner: true, isWritable: false },
      { pubkey: deriveFeedLog(a.program, a.set), isSigner: false, isWritable: false },
    ] }),
    memoIx(memoText(a.event)),
  );
}

/** a zero self-transfer that names the feed log, plus the wake memo, the ticket and the feed's marks (`firstInHour`: also the hour's; `caller`: also the one wake that this caller has in the hour). The pushers accept it only when the root admin signed. */
export function wakeFeedTx(program: PublicKey, set: PublicKey, admin: PublicKey, feed: PublicKey, ticket: Ticket, bucket: number, firstInHour = true, caller: string | null = null): Transaction {
  const carrier = SystemProgram.transfer({ fromPubkey: admin, toPubkey: admin, lamports: 0 });
  carrier.keys.push({ pubkey: deriveFeedLog(program, set), isSigner: false, isWritable: false });
  const event: WakeEvent = { pf: 1, op: "wake", f: feed.toBase58() };
  const tx = new Transaction().add(carrier, memoIx(memoText(event)), ...allocateOnce(admin, ticketSeed(set, ticket.hour, ticket.n), ticket.rentLamports), ...allocateOnce(admin, markSeed(feed, bucket), ticket.rentLamports), ...(firstInHour ? allocateOnce(admin, hourSeed(feed, ticket.hour), ticket.rentLamports) : []), ...(caller ? allocateOnce(admin, callerSeed(caller, ticket.hour), ticket.rentLamports) : []));
  tx.feePayer = admin;
  return tx;
}

/**
 * "Somebody is looking at this token": the pools a feed would be made of, before there is one, so the pushers can read them early and have a price the moment it exists.
 * Carried like a wake (the admin signs, the log is named). Nothing is made or posted on it: that still takes the feed account and its policy hash. Not a feed event, so
 * whatever reads the log and does not know it skips it.
 */
export function warmFeedTx(program: PublicKey, set: PublicKey, admin: PublicKey, event: FeedEvent): Transaction {
  const carrier = SystemProgram.transfer({ fromPubkey: admin, toPubkey: admin, lamports: 0 });
  carrier.keys.push({ pubkey: deriveFeedLog(program, set), isSigner: false, isWritable: false });
  memoText(event); // the same checks a feed's memo gets
  const tx = new Transaction().add(carrier, memoIx(JSON.stringify({ ...event, op: "warm" })));
  tx.feePayer = admin;
  return tx;
}
