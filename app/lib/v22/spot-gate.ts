/**
 * v2.2 in-transaction OPEN gate, app side. On a market whose DepthSourceV22 pin (PDA ["depth_src", market] under the wrapper) is ACTIVE,
 * every TradeCpi (tag 10) / EvictAndTradeCpi (tag 119) carries a trailing READ-ONLY spot proof:
 *   [pool, baseVault, quoteVault, Pyth SOL/USD push feed (only when quote_mint is WSOL), depthSourcePda]
 * inserted BEFORE the LevGuard account (`withLevGuardTail` runs after `withSpotProofTail`, so the guard stays LAST).
 * Without it an OPEN fails Custom(150); a pool spot more than 50 bps from the mark fails Custom(151). A user-chosen CLOSE (the owner-signed
 * RebalanceReduce, tag 44, accounts [owner, market, portfolio, ...tail]) needs the proof too (150 without it).
 *
 * Pin layout (16-byte header + 256-byte body = 272 B, owned by the wrapper): body 64..96 pool, 96..128 base_vault, 128..160 quote_vault,
 * 192..224 quote_mint, flags byte at body 244 (bit 0 = active). Design: jobs-1209/jobgate/DESIGN.md.
 *
 * Latency: callers fetch this IN PARALLEL with `levGuardExists` (Promise.all), so the gate adds no serial RPC round trip.
 * Caching: a hit is kept 60 s (the pin can be re-pointed), a miss (no pin / inactive) for ~20 s, a failed read is never cached.
 * A market once seen pinned stays "known pinned" until a read says otherwise: a CLOSE there is never sent without the tail (throws instead).
 */
import { UserFacingError } from "@/lib/errorMessages";
import { SPOT_GATE_COPY } from "./lev-guard-copy";
import { PublicKey, type AccountMeta, type Connection, type TransactionInstruction } from "@solana/web3.js";

export const DEPTH_SOURCE_PIN_LEN = 272;
const HEADER = 16;
const OFF = { pool: 64, baseVault: 96, quoteVault: 128, quoteMint: 192, flags: 244 } as const;

export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
/** Pyth SOL/USD push feed the gate reads when the pool is quoted in WSOL. */
export const PYTH_SOL_USD_PUSH_FEED = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");

/** The pin PDA of a market (`["depth_src", market]` under the wrapper). */
export function depthSourcePda(programId: PublicKey, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("depth_src"), market.toBuffer()], programId)[0];
}

/** Decode an ACTIVE pin into the proof tail, or null (wrong owner/length, or inactive). Pure. */
export function decodeSpotProofTail(
  info: { owner: PublicKey; data: Uint8Array } | null,
  programId: PublicKey,
  pinPda: PublicKey,
): AccountMeta[] | null {
  if (!info || !info.owner.equals(programId) || info.data.length !== DEPTH_SOURCE_PIN_LEN) return null;
  const body = info.data.subarray(HEADER);
  if ((body[OFF.flags]! & 1) === 0) return null;
  const at = (o: number): PublicKey => new PublicKey(body.slice(o, o + 32));
  const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
  const tail = [ro(at(OFF.pool)), ro(at(OFF.baseVault)), ro(at(OFF.quoteVault))];
  if (at(OFF.quoteMint).equals(WSOL_MINT)) tail.push(ro(PYTH_SOL_USD_PUSH_FEED));
  tail.push(ro(pinPda));
  return tail;
}

/**
 * Append the proof only to a user-chosen OPEN/CLOSE that the wrapper gates (TradeCpi 10, EvictAndTradeCpi 119, RebalanceReduce 44)
 * and only when a tail exists. Pure; the single "append or not" rule. RebalanceReduce has no LevGuard, so the tail is last.
 */
export function shouldAppendSpotProof(tail: AccountMeta[] | null | undefined, ixData: Uint8Array): boolean {
  if (!tail || tail.length === 0) return false;
  const tag = ixData[0];
  return tag === 10 || tag === 119 || tag === 44;
}

/** Insert the tail at the END of the keys. Call BEFORE `withLevGuardTail` so the guard stays last. Otherwise returns `ix` untouched. */
export function withSpotProofTail(ix: TransactionInstruction, tail: AccountMeta[] | null | undefined): TransactionInstruction {
  if (!shouldAppendSpotProof(tail, ix.data)) return ix;
  ix.keys.push(...tail!.map((m) => ({ ...m })));
  return ix;
}

const HIT = new Map<string, { tail: AccountMeta[]; at: number }>();
const MISS = new Map<string, number>();
/** Markets seen pinned whose pin has not since been read as absent/inactive. Survives HIT expiry and `dropSpotProofTail`. */
const KNOWN_PINNED = new Set<string>();
export const SPOT_PIN_MISS_TTL_MS = 20_000;
export const SPOT_PIN_HIT_TTL_MS = 60_000;

/** A close on a known-pinned market could not get its proof tail. Its message is the user-facing close copy. */
export class SpotProofUnavailableError extends UserFacingError {
  constructor() {
    super(SPOT_GATE_COPY.proofMissingClose);
    this.name = "SpotProofUnavailableError";
  }
}
const key = (programId: PublicKey, market: PublicKey): string => `${programId.toBase58()}:${market.toBase58()}`;

/** True while the market's pin was last read as active (survives HIT expiry and a drop). */
export function isSpotPinKnown(programId: PublicKey, market: PublicKey): boolean {
  return KNOWN_PINNED.has(key(programId, market));
}

/** Test hook: forget everything cached. */
export function resetSpotGateCache(): void {
  HIT.clear();
  MISS.clear();
  KNOWN_PINNED.clear();
}

/** Forget one market's cached entry (a 150 says the cached proof is stale). It stays "known pinned" so a close still refuses to go without the tail. */
export function dropSpotProofTail(programId: PublicKey, market: PublicKey): void {
  const k = key(programId, market);
  HIT.delete(k);
  MISS.delete(k);
}

/**
 * The proof tail for a market with an ACTIVE pin, else null. One `getAccountInfo`, cached per market. A failed read (or an underivable
 * address) answers null WITHOUT caching, after one retry, so the trade is built as before and never blocked by this lookup.
 */
export async function fetchSpotProofTail(
  connection: Pick<Connection, "getAccountInfo">,
  programId: PublicKey,
  market: PublicKey,
  now: () => number = Date.now,
  opts: { forClose?: boolean } = {},
): Promise<AccountMeta[] | null> {
  const k = key(programId, market);
  const hit = HIT.get(k);
  if (hit && now() - hit.at < SPOT_PIN_HIT_TTL_MS) return hit.tail;
  if (hit) HIT.delete(k);
  const missAt = MISS.get(k);
  if (missAt !== undefined && now() - missAt < SPOT_PIN_MISS_TTL_MS) return null;
  // A close on a market known to be pinned is never sent tail-less: an unreadable pin refuses it (user-facing close copy).
  const unreadable = (): null => {
    if (opts.forClose && KNOWN_PINNED.has(k)) throw new SpotProofUnavailableError();
    return null;
  };
  let pda: PublicKey;
  try {
    pda = depthSourcePda(programId, market);
  } catch {
    return unreadable();
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const tail = decodeSpotProofTail(await connection.getAccountInfo(pda, "confirmed"), programId, pda);
      if (tail) {
        HIT.set(k, { tail, at: now() });
        KNOWN_PINNED.add(k);
      } else {
        MISS.set(k, now());
        KNOWN_PINNED.delete(k);
      }
      return tail;
    } catch {
      // retry once, then fall through to the uncached null
    }
  }
  return unreadable();
}
