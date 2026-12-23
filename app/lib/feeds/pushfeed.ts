/**
 * The part of Companions.PushFeed the registrar needs (ported from the companions client; layouts mirror Companions/PushFeed.lean): InitFeed, the 512 B
 * feed record, the feed-log address and the two transactions (create a feed, wake a feed). No I/O.
 *
 * The feed-log address is named as an EXTRA read-only account of an instruction that ignores surplus accounts (InitFeed requires `n >= 4`; the System
 * program takes its first two). It cannot be a memo account: SPL Memo requires every account passed to it to sign, and nobody can sign for a PDA.
 */
import { createHash } from "node:crypto";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { readU64LE } from "@/lib/u64le";
import { expandUserPolicy, FEED_LOG_SEED, MEMO_PROGRAM, memoText, type FeedEvent, type WakeEvent } from "./user-policy";

export const FEED_SIZE = 512;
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

export interface FeedRecord { publishSlot: bigint; unitExp: number; set: PublicKey; /** hex. Text, not bytes: web3.js may hand out the npm Buffer, and its equals() throws on a Node one */ policyHash: string }
/** null = not an initialised PushFeed feed. The caller checks the account OWNER. */
export function parseFeed(b: Buffer): FeedRecord | null {
  if (b.length !== FEED_SIZE || b.toString("latin1", 32, 36) !== "PFDA") return null;
  return { publishSlot: readU64LE(b, 24), unitExp: b.readInt8(38), set: new PublicKey(b.subarray(40, 72)), policyHash: b.toString("hex", 72, 104) };
}

const memoIx = (text: string): TransactionInstruction => new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(text, "utf8") });

export interface CreateArgs { program: PublicKey; set: PublicKey; admin: PublicKey; feed: Keypair; event: FeedEvent; rentLamports: number; /** lamports a stranger already sent to the address */ prefunded?: number }
/** create the 512 B account + InitFeed + memo, atomically. Signers: admin (fee payer), then the feed key. */
export function createFeedTx(a: CreateArgs): Transaction {
  const feed = a.feed.publicKey;
  const data = Buffer.alloc(40); data[0] = 2; data.writeInt8(a.event.u, 1); policyHash(a.event).copy(data, 8);
  const tx = new Transaction();
  tx.feePayer = a.admin;
  if (!a.prefunded) tx.add(SystemProgram.createAccount({ fromPubkey: a.admin, newAccountPubkey: feed, lamports: a.rentLamports, space: FEED_SIZE, programId: a.program }));
  else { // CreateAccount refuses an address that holds lamports: anyone could block a mint's feed by sending 1 lamport after a failed attempt
    if (a.prefunded < a.rentLamports) tx.add(SystemProgram.transfer({ fromPubkey: a.admin, toPubkey: feed, lamports: a.rentLamports - a.prefunded }));
    tx.add(SystemProgram.allocate({ accountPubkey: feed, space: FEED_SIZE }), SystemProgram.assign({ accountPubkey: feed, programId: a.program }));
  }
  return tx.add(
    new TransactionInstruction({ programId: a.program, data, keys: [
      { pubkey: feed, isSigner: false, isWritable: true }, { pubkey: a.set, isSigner: false, isWritable: false },
      { pubkey: deriveRoot(a.program), isSigner: false, isWritable: true }, { pubkey: a.admin, isSigner: true, isWritable: false },
      { pubkey: deriveFeedLog(a.program, a.set), isSigner: false, isWritable: false },
    ] }),
    memoIx(memoText(a.event)),
  );
}

/** a zero self-transfer that names the feed log, plus the wake memo. The pushers accept it only when the root admin signed. */
export function wakeFeedTx(program: PublicKey, set: PublicKey, admin: PublicKey, feed: PublicKey): Transaction {
  const carrier = SystemProgram.transfer({ fromPubkey: admin, toPubkey: admin, lamports: 0 });
  carrier.keys.push({ pubkey: deriveFeedLog(program, set), isSigner: false, isWritable: false });
  const event: WakeEvent = { pf: 1, op: "wake", f: feed.toBase58() };
  const tx = new Transaction().add(carrier, memoIx(memoText(event)));
  tx.feePayer = admin;
  return tx;
}
