/**
 * J10: every chain value a v2.2 ticket order SIGNS, from ONE batched read.
 *
 * Before, the order read them one after another between the confirm click and the wallet: both portfolios' identity + the market id,
 * then the fee cap (market + matcher context), then the leverage guard, then the taker portfolio again, then the market again (self-heal),
 * then market + LP + guard + slot again (busy-side fee). Here one `getMultipleAccountsInfoAndContext` returns the market, the taker and
 * LP portfolios, the matcher context and the leverage guard at one slot, and pure functions derive the same values from those bytes.
 *
 * Safety contract (the "foolproof" part):
 *  - A snapshot read BEFORE the click (the confirm screen's prefetch) may be used to BUILD the order, never to sign it on its own. The
 *    order's pre-sign check compares `signedTermsKey` of the prefetched snapshot with a snapshot whose read STARTED after the click;
 *    any difference refuses the attempt (PrefetchStaleError, nothing signed) and the order is rebuilt from the fresh read.
 *  - The busy-side fee guard reads its rate from a snapshot finished at most FRESH_FOR_SIGN_MS before the wallet opens; older, it reads
 *    again. Unreadable stays fail-closed (BusyFeeUnreadableError), as before.
 *  - The blockhash is not part of a snapshot: sendTx still fetches it per attempt and refreshes it before the hand-off.
 */
import type { AccountInfo, Connection, PublicKey } from "@solana/web3.js";
import { readAssetMarketId, readPortfolioIdentity, type PortfolioIdentity } from "@/lib/v18-wire";
import { resolveTradeFeeBps, withConfirmedBusy } from "@/lib/limits/trade-fee-resolve";
import { BusyFeeUnreadableError } from "@/lib/v22/busy-fee-unreadable";
import { busyFeeBpsFromBytes, type BusyGuard } from "@/lib/v22/fresh-busy-fee";
import { levGuardPda } from "@/lib/v22/lev-guard";
import { decodeMarketEngineView, signedPositionForAsset } from "@/lib/limits/decode";
import { parsePortfolio } from "@/lib/v22/layout";
import { effectivePositionFromBytes } from "@/lib/position-change";
import type { FundingSample } from "@/lib/funding-flow";

/** A read finished longer ago than this is not used for the busy-side check at hand-off (it is read again). */
export const FRESH_FOR_SIGN_MS = 2_000;
/** A prefetched snapshot older than this is not used to build an order (the order waits for its own read). */
export const PREFETCH_MAX_AGE_MS = 15_000;
const READ_TIMEOUT_MS = 4_000;

export interface TradeSnapshotKeys {
  programId: PublicKey;
  market: PublicKey;
  taker: PublicKey;
  lp: PublicKey;
  matcherCtx: PublicKey;
  /** The LP portfolio the busy-side fee is computed from, when it is not `lp` (null = same as `lp`). */
  busyLp?: PublicKey | null;
}

export interface TradeSnapshot {
  keys: TradeSnapshotKeys;
  /** Slot the RPC served the read at. */
  slot: bigint;
  /** Date.now() when the read was sent and when it came back. */
  startedAt: number;
  at: number;
  market: Uint8Array;
  taker: Uint8Array | null;
  lp: Uint8Array | null;
  matcherCtx: Uint8Array | null;
  /** undefined = not read (no guard address); null = read and absent. */
  guard: AccountInfo<Buffer> | null | undefined;
  busyLp: Uint8Array | null;
}

/**
 * The batched read failed. The cause stays in the message (council job910-4034 F3) so the user line is the base's: a rate limit reads
 * "Network busy", a missing market "Page out of date", anything else "Couldn't read the market from Solana. Nothing was sent."
 * (lib/limits/user-message.ts).
 */
export class SnapshotReadError extends Error {
  constructor(cause: unknown) {
    const why = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "unknown error";
    super(`market read failed: ${why}`, { cause });
    this.name = "SnapshotReadError";
  }
}

/** Thrown by the pre-sign check when the prefetched values an order was built from differ from a read made after the click. Nothing signed. */
export class PrefetchStaleError extends Error {
  constructor() {
    super("The market changed while the order was prepared; it is being rebuilt. Nothing was signed.");
    this.name = "PrefetchStaleError";
  }
}

export function isPrefetchStaleError(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "PrefetchStaleError";
}

function sameKeys(a: TradeSnapshotKeys, b: TradeSnapshotKeys): boolean {
  const eq = (x: PublicKey | null | undefined, y: PublicKey | null | undefined) => (x ?? null) === (y ?? null) || (!!x && !!y && x.equals(y));
  return a.programId.equals(b.programId) && a.market.equals(b.market) && a.taker.equals(b.taker) && a.lp.equals(b.lp) && a.matcherCtx.equals(b.matcherCtx) && eq(a.busyLp, b.busyLp);
}

/** One batched read (one RPC round trip), retried once after 300 ms on an error, like the readers it replaces. Throws SnapshotReadError. */
export async function readTradeSnapshot(
  connection: Pick<Connection, "getMultipleAccountsInfoAndContext">,
  keys: TradeSnapshotKeys,
  opts: { minContextSlot?: number; withGuard: boolean; now?: () => number },
): Promise<TradeSnapshot> {
  const now = opts.now ?? Date.now;
  let guardPk: PublicKey | null = null;
  if (opts.withGuard) {
    try { guardPk = levGuardPda(keys.programId, keys.market); } catch { guardPk = null; }
  }
  const list: PublicKey[] = [keys.market, keys.taker, keys.lp, keys.matcherCtx];
  if (guardPk) list.push(guardPk);
  if (keys.busyLp && !keys.busyLp.equals(keys.lp)) list.push(keys.busyLp);
  let cause: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300));
    const startedAt = now();
    try {
      const res = await Promise.race([
        connection.getMultipleAccountsInfoAndContext(list, { commitment: "confirmed", ...(opts.minContextSlot !== undefined ? { minContextSlot: opts.minContextSlot } : {}) }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("market read timed out")), READ_TIMEOUT_MS)),
      ]);
      const v = res.value;
      if (!v[0]) { cause = new Error("market account missing"); continue; }
      const bytes = (i: number) => (v[i] ? new Uint8Array(v[i]!.data) : null);
      const busyIdx = keys.busyLp && !keys.busyLp.equals(keys.lp) ? (guardPk ? 5 : 4) : null;
      return {
        keys,
        slot: BigInt(res.context.slot),
        startedAt,
        at: now(),
        market: new Uint8Array(v[0].data),
        taker: bytes(1),
        lp: bytes(2),
        matcherCtx: bytes(3),
        guard: guardPk ? (v[4] ?? null) : undefined,
        busyLp: busyIdx !== null ? bytes(busyIdx) : bytes(2),
      };
    } catch (e) {
      cause = e;
    }
  }
  throw new SnapshotReadError(cause);
}

export interface FeeOpts {
  fallback?: bigint;
  confirmedUtilFeeBps?: bigint;
  fallbackIncludesBusy?: boolean;
  strict?: boolean;
}

/** Everything an order derives from the chain before it is signed. */
export interface TradeTerms {
  takerId: PortfolioIdentity;
  lpId: PortfolioIdentity;
  marketId: bigint;
  /** The fee cap signed (undefined = none; the market's base fee path). */
  feeBps: bigint | undefined;
  levGuard: boolean;
  /** The taker portfolio's facts the order is planned from (crank, maintenance, zero-fill check, v2.1 allocation). */
  hasActiveLegs: boolean;
  takerBeforeQ: bigint | null;
  beforePosQ: bigint | null;
  v21BeforeQ: bigint | null;
  /** readBeforeTradeFull on the same bytes (the open's funding memo). */
  beforeFull: { q: bigint; funding: FundingSample | null } | null;
}

/**
 * Pure. Throws what the serial readers threw: a missing / unreadable portfolio is "account not found", a strict fee read that cannot be
 * resolved is BusyFeeUnreadableError (never signed on fee terms the app could not read).
 */
export function deriveTradeTerms(
  s: TradeSnapshot,
  o: { fee: FeeOpts | null; limitsMarketId: bigint | null; v21: boolean; takerMarketIdFromRaw: bigint | null },
): TradeTerms {
  if (!s.taker) throw new Error(`account not found: ${s.keys.taker.toBase58()}`);
  if (!s.lp) throw new Error(`account not found: ${s.keys.lp.toBase58()}`);
  const takerId = readPortfolioIdentity(s.taker);
  const lpId = readPortfolioIdentity(s.lp);
  const marketId = readAssetMarketId(s.market, 0);
  let feeBps: bigint | undefined;
  if (o.fee) {
    const r = resolveTradeFeeBps({ marketData: s.market, matcherCtxData: s.matcherCtx, confirmedUtilFeeBps: o.fee.confirmedUtilFeeBps });
    if (r) feeBps = r.feeBps;
    else if (o.fee.strict) throw new BusyFeeUnreadableError(new Error("market bytes not readable"));
    else feeBps = withConfirmedBusy(o.fee.fallback, o.fee.confirmedUtilFeeBps, o.fee.fallbackIncludesBusy === true, decodeMarketEngineView(s.market, 0)?.maxTradingFeeBps);
  }
  const g = s.guard;
  const levGuard = !!g && g.owner.equals(s.keys.programId) && g.data.length > 0;
  // Same reads as the old portfolio block (useTrade), on the same bytes.
  let hasActiveLegs = false;
  let takerBeforeQ: bigint | null = null;
  let beforePosQ: bigint | null = null;
  let v21BeforeQ: bigint | null = null;
  try {
    const pf = parsePortfolio(s.taker);
    hasActiveLegs = pf.legs.some((l) => l.active);
    if (o.takerMarketIdFromRaw !== null) takerBeforeQ = signedPositionForAsset(s.taker, 0, o.takerMarketIdFromRaw);
    if (o.v21 && o.takerMarketIdFromRaw !== null) v21BeforeQ = signedPositionForAsset(s.taker, 0, o.takerMarketIdFromRaw);
    if (o.limitsMarketId !== null) beforePosQ = signedPositionForAsset(s.taker, 0, o.limitsMarketId);
  } catch {
    hasActiveLegs = false;
  }
  return { takerId, lpId, marketId, feeBps, levGuard, hasActiveLegs, takerBeforeQ, beforePosQ, v21BeforeQ, beforeFull: effectivePositionFromBytes(s.taker, s.market) };
}

/** A canonical string of every term that reaches the signed bytes or decides what is sent. Equal strings = the same order. */
export function signedTermsKey(t: TradeTerms): string {
  const id = (x: PortfolioIdentity) => `${x.portfolioId}/${x.matcherSequence}/${x.positionEpoch}`;
  const f = t.beforeFull?.funding;
  return [
    id(t.takerId), id(t.lpId), t.marketId, t.feeBps ?? "-", t.levGuard, t.hasActiveLegs, t.takerBeforeQ ?? "-", t.beforePosQ ?? "-", t.v21BeforeQ ?? "-",
    t.beforeFull ? t.beforeFull.q : "-", f ? JSON.stringify(f, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : "-",
  ].join("|");
}

/** The busy-side rate for this order from a snapshot (null = unreadable: the caller fails closed). */
export function busyFeeFromSnapshot(s: TradeSnapshot, g: Pick<BusyGuard, "direction" | "takerEffQ" | "sizeQ">): bigint | null {
  const lpPk = s.keys.busyLp ?? s.keys.lp;
  return busyFeeBpsFromBytes({
    programId: s.keys.programId,
    market: s.keys.market,
    raw: s.market,
    lpPk,
    lpInfo: s.busyLp ? { data: s.busyLp } : null,
    guardInfo: s.guard === undefined ? undefined : s.guard,
    slot: s.slot,
    g,
  });
}

// ── Prefetch (the confirm screen) ─────────────────────────────────────────────

let prefetched: { keys: TradeSnapshotKeys; p: Promise<TradeSnapshot> } | null = null;

/** Starts a read for these keys (the confirm screen opened). Fire and forget; a failure only means the order reads for itself. */
export function prefetchTradeSnapshot(
  connection: Pick<Connection, "getMultipleAccountsInfoAndContext">,
  keys: TradeSnapshotKeys,
  opts: { minContextSlot?: number; withGuard: boolean },
): void {
  const p = readTradeSnapshot(connection, keys, opts);
  p.catch(() => {});
  prefetched = { keys, p };
}

/**
 * The prefetched snapshot for exactly these keys, at most PREFETCH_MAX_AGE_MS old (an in-flight prefetch is awaited: it can only be
 * sooner than a new read). Consumed: one order uses it once. Never the basis for signing on its own (see the module header).
 */
export async function takePrefetchedSnapshot(keys: TradeSnapshotKeys, now: () => number = Date.now): Promise<TradeSnapshot | null> {
  const p = prefetched;
  prefetched = null;
  if (!p || !sameKeys(p.keys, keys)) return null;
  const done = await p.p.catch(() => null);
  if (!done) return null;
  return now() - done.at <= PREFETCH_MAX_AGE_MS ? done : null;
}

/** Test hook. */
export function __resetTradeSnapshotPrefetch(): void {
  prefetched = null;
}
