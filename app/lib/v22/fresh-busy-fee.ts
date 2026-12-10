/**
 * Council r9 delta review MED-A: the busy-side (utilisation) fee for THIS market, side and size, read FRESH from the chain right before an
 * order is signed. It is the same pure computation the ticket quotes with (`growthFor` + `growthTicketDecision`, whose `fee.utilFeeBps` is the
 * ticket's `utilFeeBps`), fed with a fresh read of the slab, the LP portfolio and the clock instead of the ticket's 20 s poll.
 *
 * Why this and not a tighter fee cap: devnet's matcher fee is adaptive (10-80 bps), so one cap cannot tell the matcher's part from the busy
 * part. The cap signed stays the chain cap (as before); this guard is what stops an order whose busy rate rose after the confirm screen.
 * Round 10: it fails closed (see `assertBusyFeeNotRisen`).
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import { PublicKey as Pk } from "@solana/web3.js";
import { growthFor, decodeMarketLevGuard, type LpView } from "@/hooks/useMarketLimits";
import { decodeAssetVaultLp, decodeMarketEngineView, decodePortfolioLegs, decodePortfolioRisk, signedPositionForAsset } from "@/lib/limits/decode";
import { resolveLpAccounts } from "@/lib/limits/lp-discovery";
import { lpEffectiveSignedQ } from "@/lib/limits/lp-inventory-room";
import { growthRecordPresence, growthTicketDecision } from "@/lib/v21/growth-market";
import { levGuardPda } from "@/lib/v22/lev-guard";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { BusyFeeUnreadableError, withTimeout } from "@/lib/v22/busy-fee-unreadable";

export { BusyFeeUnreadableError, BUSY_FEE_UNREADABLE_MESSAGE } from "@/lib/v22/busy-fee-unreadable";

/** One read gets this long; a second (the only retry) gets the same. Worst case about 8.3 s before the order is refused. */
export const BUSY_READ_TIMEOUT_MS = 4_000;
const BUSY_RETRY_DELAY_MS = 300;

export interface BusyGuard {
  /** The busy-side rate (bps) the confirm screen showed. */
  confirmedBusyFeeBps: bigint;
  /** Side of the order. */
  direction: "long" | "short";
  /** The taker's effective position before the order (signed), as the ticket quoted from. */
  takerEffQ: bigint;
  /** Size of the order (positive). */
  sizeQ: bigint;
}

/** The busy-side bps for the order now; 0n when the asset has no growth record; null when it cannot be read (never a guess). */
export async function readFreshBusyFeeBps(
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo" | "getSlot">,
  programId: PublicKey,
  market: PublicKey,
  g: Pick<BusyGuard, "direction" | "takerEffQ" | "sizeQ">,
  assetIndex = 0,
): Promise<bigint | null> {
  try {
    const slabInfo = await connection.getAccountInfo(market, "confirmed");
    if (!slabInfo) return null;
    const raw = new Uint8Array(slabInfo.data);
    const lpPk = await busyFeeLpPortfolioUncached(connection, programId, market, raw, assetIndex);
    if (lpPk === undefined) return 0n;
    if (lpPk === null) return null;
    const keys: PublicKey[] = [lpPk];
    let guardPda: PublicKey | null = null;
    if (isDevnetV22Enabled()) {
      try { guardPda = levGuardPda(programId, market); keys.push(guardPda); } catch { guardPda = null; }
    }
    const [infos, slot] = await Promise.all([connection.getMultipleAccountsInfo(keys, "confirmed"), connection.getSlot("confirmed")]);
    return busyFeeBpsFromBytes({ programId, market, raw, lpPk, lpInfo: infos[0], guardInfo: guardPda ? (infos[1] ?? null) : undefined, slot: BigInt(slot), g, assetIndex });
  } catch {
    return null;
  }
}

/**
 * The LP portfolio the busy-side fee is computed from (the asset's vault LP when bound, else the market's LP), from the slab bytes.
 * undefined = a KNOWN absence of a growth record (no busy-side fee); null = unknown (fail closed).
 */
export async function busyFeeLpPortfolioUncached(
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">,
  programId: PublicKey,
  market: PublicKey,
  raw: Uint8Array,
  assetIndex = 0,
): Promise<PublicKey | null | undefined> {
  // Only a KNOWN absence is "no busy-side fee". A record that is there but cannot be read is unknown state: fail closed (owner decision 3).
  const presence = growthRecordPresence(raw, assetIndex);
  if (presence === "undecodable") return null;
  if (presence === "absent") return undefined;
  if (!decodeMarketEngineView(raw, assetIndex)) return null;
  const vaultLp = decodeAssetVaultLp(raw, assetIndex);
  const known = vaultLp?.bound ? new Pk(vaultLp.vaultLpPortfolio) : null;
  const lpAccts = await resolveLpAccounts(connection as Connection, programId, market, known, assetIndex, { fresh: true });
  return lpAccts ? lpAccts.lpPortfolio : null;
}

/**
 * Pure: the busy-side bps from the slab, the LP portfolio, the leverage guard account and the slot, all from reads the caller made.
 * `guardInfo` undefined = the guard was not read (flag off), null = read and absent. Same answers as before the split.
 */
export function busyFeeBpsFromBytes(i: {
  programId: PublicKey;
  market: PublicKey;
  raw: Uint8Array;
  lpPk: PublicKey;
  lpInfo: { data: Uint8Array | Buffer } | null | undefined;
  guardInfo: Parameters<typeof decodeMarketLevGuard>[0] | undefined;
  slot: bigint;
  g: Pick<BusyGuard, "direction" | "takerEffQ" | "sizeQ">;
  assetIndex?: number;
}): bigint | null {
  try {
    const assetIndex = i.assetIndex ?? 0;
    const raw = i.raw;
    const presence = growthRecordPresence(raw, assetIndex);
    if (presence === "undecodable") return null;
    if (presence === "absent") return 0n;
    const engine = decodeMarketEngineView(raw, assetIndex);
    if (!engine) return null;
    const vaultLp = decodeAssetVaultLp(raw, assetIndex);
    if (!i.lpInfo) return null;
    const lpBytes = new Uint8Array(i.lpInfo.data);
    const r = decodePortfolioRisk(lpBytes);
    if (!r) return null;
    const lp: LpView = { ...r, address: i.lpPk, posQ: signedPositionForAsset(lpBytes, assetIndex, engine.marketId), legs: decodePortfolioLegs(lpBytes) };
    const lpRealQ = lpEffectiveSignedQ(lpBytes, engine, assetIndex, engine.marketId);
    const guard = i.guardInfo !== undefined ? { account: decodeMarketLevGuard(i.guardInfo, i.programId, i.market, assetIndex) } : null;
    const view = growthFor({ engine, vaultLp }, { lp, guard }, lpRealQ, raw, assetIndex, i.slot);
    if (!view) return null;
    const d = growthTicketDecision(view, i.g.direction, i.g.takerEffQ, i.g.sizeQ);
    return d.fee ? BigInt(Math.max(0, Math.round(d.fee.utilFeeBps))) : 0n;
  } catch {
    return null;
  }
}

/** Refused before the wallet: the order's busy-side rate is now higher than the one the trader confirmed. */
export class BusyFeeRoseError extends Error {
  readonly freshBps: bigint;
  constructor(freshBps: bigint) {
    super(`The busy-side fee rose to ${(Number(freshBps) / 100).toFixed(2)}% while you were reviewing. Review it again. Nothing was sent.`);
    this.name = "BusyFeeRoseError";
    this.freshBps = freshBps;
  }
}

/**
 * Runs immediately before the wallet is asked to sign (after any market / catch-up wait). FAILS CLOSED (owner decision 3, round 10):
 * - higher than confirmed => BusyFeeRoseError (nothing signed);
 * - equal or lower => proceeds;
 * - unreadable (an RPC error, a timeout, a missing or unparseable account, any unknown state) => one retry after a short pause, then
 *   BusyFeeUnreadableError (nothing signed, plain message).
 *
 * Who is guarded: every order that carries a `busyGuard`, i.e. every order placed from the trade ticket (opens, adds, flips and any
 * reduce it sends). They all go through the confirm screen. A market with no growth record answers 0n (a known "no busy fee"), so it
 * passes. Closes from the Close button (`useClosePosition`) carry no guard: a reduce-only order has no opening part and the wrapper
 * charges the busy-side fee on the opening part only, so it cannot pay one.
 */
export async function assertBusyFeeNotRisen(g: BusyGuard | undefined, read: () => Promise<bigint | null>): Promise<void> {
  if (!g) return;
  let fresh: bigint | null = null;
  let cause: unknown;
  for (let attempt = 0; attempt < 2 && fresh === null; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, BUSY_RETRY_DELAY_MS));
    try {
      fresh = await withTimeout(read, BUSY_READ_TIMEOUT_MS);
    } catch (e) {
      cause = e;
      fresh = null;
    }
  }
  if (fresh === null) throw new BusyFeeUnreadableError(cause);
  if (fresh > g.confirmedBusyFeeBps) throw new BusyFeeRoseError(fresh);
}

/** Council job910-4034 r3 F6: the resolved busy-fee LP key per market, so the confirm click needs no chain read to know which account to put in the snapshot. */
export const BUSY_LP_KEY_TTL_MS = 60_000;
const busyLpKeyCache = new Map<string, { lp: PublicKey; ts: number; boundAtResolve: boolean }>();
const busyLpCacheKey = (programId: PublicKey, market: PublicKey, assetIndex: number) => `${programId.toBase58()}|${market.toBase58()}|${assetIndex}`;
export function __resetBusyLpKeyCacheForTest(): void { busyLpKeyCache.clear(); }

/**
 * Same answers as busyFeeLpPortfolioUncached. `refresh: true` (the confirm-screen prefetch) always resolves from the chain and stores the
 * key; otherwise a key resolved <= 60 s ago is reused with no chain read. The key is only WHICH account the snapshot reads; its bytes are
 * still read after the click and proven (decodeAssetVaultLp binding comes from the live slab bytes: a changed binding misses the cache).
 */
export async function busyFeeLpPortfolio(
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">,
  programId: PublicKey,
  market: PublicKey,
  raw: Uint8Array,
  assetIndex = 0,
  opts: { refresh?: boolean; now?: number } = {},
): Promise<PublicKey | null | undefined> {
  const now = opts.now ?? Date.now();
  const ck = busyLpCacheKey(programId, market, assetIndex);
  if (!opts.refresh) {
    const hit = busyLpKeyCache.get(ck);
    if (hit && now - hit.ts <= BUSY_LP_KEY_TTL_MS && busyLpBindingMatches(raw, hit.lp, hit.boundAtResolve, assetIndex)) return hit.lp;
  }
  const lp = await busyFeeLpPortfolioUncached(connection, programId, market, raw, assetIndex);
  if (lp instanceof Pk) busyLpKeyCache.set(ck, { lp, ts: now, boundAtResolve: liveVaultLpBound(raw, assetIndex) });
  return lp;
}

function liveVaultLpBound(raw: Uint8Array, assetIndex: number): boolean {
  return decodeAssetVaultLp(raw, assetIndex)?.bound === true;
}

/** Any change in the live slab's bound state (bound->unbound included) misses the cache; while bound, the live vault LP must be the cached key. */
function busyLpBindingMatches(raw: Uint8Array, lp: PublicKey, boundAtResolve: boolean, assetIndex: number): boolean {
  const presence = growthRecordPresence(raw, assetIndex);
  if (presence !== "present") return false;
  if (!decodeMarketEngineView(raw, assetIndex)) return false;
  const vaultLp = decodeAssetVaultLp(raw, assetIndex);
  const boundNow = vaultLp?.bound === true;
  if (boundNow !== boundAtResolve) return false;
  return boundNow ? new Pk(vaultLp!.vaultLpPortfolio).equals(lp) : true;
}
