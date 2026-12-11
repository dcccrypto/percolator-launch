/**
 * PERC-376: Devnet faucet endpoint
 *
 * POST /api/faucet { wallet: string, type: "sol" | "usdc" }
 *
 * GH#1399: Unknown type values now return 400 instead of silently routing to USDC.
 * GH#1815: type is required; a missing type returns 400.
 *
 * type="sol"  → airdrops 2 SOL via requestAirdrop on devnet public RPC
 * type="usdc" → mints 10,000 test USDC
 *
 * Rate-limited: 1 claim per wallet per type per 24h (tracked in Supabase auto_fund_log).
 *
 * GH#1382 (PERC-1233): switched from raw Keypair + sendAndConfirmTransaction to
 * getDevnetMintSigner() + sendRawTransaction (sealed signer, same as auto-fund / devnet-airdrop).
 * Added on-chain mint authority check → 400 (not 500) on mismatch.
 *
 * GH#1803: DB rate-limit check (tryFaucetGate) now runs a SELECT pre-check BEFORE
 * any INSERT or RPC call, so rate-limited wallets get 429 consistently on first call.
 * Previously, a transient DB connection error on first call could cause fail-open,
 * letting the RPC path run and returning a confusing "devnet unavailable" 503.
 */

import { NextRequest, NextResponse } from "next/server";
import { getSolFaucetSigner, grantServerSol, type ServerSolGrant } from "@/lib/server-sol-faucet";
import { getClientIp } from "@/lib/get-client-ip";
import { checkFundRateLimit } from "@/lib/fund-ip-rate-limit";
import {
  Connection,
  PublicKey,
  Transaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAccount,
} from "@solana/spl-token";
import { getConfig } from "@/lib/config";
import { getServerConnection } from "@/lib/server-rpc";
import { getDevnetMintSigner } from "@/lib/devnet-signer";
import { isRateLimitError, withRateLimitRetry } from "@/lib/rpc-429-retry";
import { assertSuccessfulConfirmation } from "@/lib/transaction-confirmation";
import * as Sentry from "@sentry/nextjs";
import bs58 from "bs58";
import { findRecentOnchainClaim, onchainClaimCheckFailure } from "@/lib/sim-usdc-onchain-claim";
import {
  SIM_USDC_ALREADY_CLAIMED,
  SIM_USDC_CLAIM_FUND_TYPE,
  clearSimUsdcClaimInMemory,
  recordSimUsdcClaimInMemory,
  simUsdcClaimInMemory,
} from "@/lib/sim-usdc-claim";
import {
  SIM_USDC_CLAIM_IN_PROGRESS,
  buildClaimMarkerInstructions,
  isClaimMarkerCollision,
  tryAcquireClaimLock,
} from "@/lib/sim-usdc-claim-guard";

// ── In-memory rate-limit fallback (when Supabase unavailable) ─────────────────
const _faucetClaims = new Map<string, number>();
const _FAUCET_RATE_MS = 24 * 60 * 60 * 1000;

/** A Sim-USDC key ("<wallet>:usdc") uses the map /api/playground/faucet shares (lib/sim-usdc-claim.ts). */
function _simUsdcWallet(key: string): string | null {
  return key.endsWith(`:${SIM_USDC_CLAIM_FUND_TYPE}`) ? key.slice(0, -(SIM_USDC_CLAIM_FUND_TYPE.length + 1)) : null;
}

function _faucetIsLimited(key: string): { limited: boolean; nextClaimAt: string | null } {
  const simWallet = _simUsdcWallet(key);
  if (simWallet !== null) return simUsdcClaimInMemory(simWallet);
  const last = _faucetClaims.get(key);
  if (last === undefined) return { limited: false, nextClaimAt: null };
  const elapsed = Date.now() - last;
  if (elapsed < _FAUCET_RATE_MS) {
    return { limited: true, nextClaimAt: new Date(last + _FAUCET_RATE_MS).toISOString() };
  }
  return { limited: false, nextClaimAt: null };
}

function _faucetRecord(key: string): void {
  const simWallet = _simUsdcWallet(key);
  if (simWallet !== null) {
    recordSimUsdcClaimInMemory(simWallet);
    return;
  }
  _faucetClaims.set(key, Date.now());
}

/**
 * RC17-2: mints answered 202 pending, keyed by signature. When check-again finds the mint FAILED on chain, the claim recorded
 * for it here is released (only signatures this route sent can release anything; a caller cannot name a claim).
 */
const _pendingMints = new Map<string, { rateKey: string; claimId?: number; at: number }>();
function _rememberPendingMint(sig: string, rateKey: string, claimId?: number): void {
  const now = Date.now();
  for (const [k, v] of _pendingMints) if (now - v.at > _FAUCET_RATE_MS) _pendingMints.delete(k);
  if (_pendingMints.size >= 2_000) { const first = _pendingMints.keys().next().value; if (first !== undefined) _pendingMints.delete(first); }
  _pendingMints.set(sig, { rateKey, claimId, at: now });
}
/**
 * Gives back the claim of a mint that FAILED on chain. Returns true only when the durable DB gate row was actually released
 * (the in-memory map alone does not count: another instance still reads the DB). A Supabase error propagates.
 * Memory first (id recorded at send time); when this instance never saw the signature (another instance, a recycled one, the cap),
 * fall back to the DB row for the wallet the caller names, but only if the failed tx is one of ours for that wallet and the row was
 * claimed no later than the tx's block time.
 */
async function _releaseFailedMint(sig: string, walletParam: string | null): Promise<boolean> {
  const sb = (await import("@/lib/supabase")).getServiceClient();
  const { releaseFaucetClaimStrict } = await import("@/lib/faucet-rate-gate");
  const m = _pendingMints.get(sig);
  if (m) {
    const simWallet = _simUsdcWallet(m.rateKey);
    if (simWallet !== null) clearSimUsdcClaimInMemory(simWallet); else _faucetClaims.delete(m.rateKey);
    if (m.claimId == null) { _pendingMints.delete(sig); return false; }
    const ok = await withTimeout(releaseFaucetClaimStrict(sb, { id: m.claimId }), 3_000);
    _pendingMints.delete(sig);
    return ok;
  }
  if (!walletParam) return false;
  let wallet: PublicKey;
  try { wallet = new PublicKey(walletParam); } catch { return false; }
  const tx = await withTimeout(getServerConnection("confirmed").getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }), 4_000);
  if (!tx || tx.blockTime == null) return false;
  const msg = tx.transaction.message;
  const keys = "staticAccountKeys" in msg ? msg.staticAccountKeys : (msg as unknown as { accountKeys: PublicKey[] }).accountKeys;
  if (!keys.some((k) => k.equals(wallet))) return false;
  const signer = getDevnetMintSigner();
  if (!signer || !keys[0]?.equals(new PublicKey(signer.publicKey()))) return false;
  const rateKey = `${wallet.toBase58()}:usdc`;
  const simWallet = _simUsdcWallet(rateKey);
  if (simWallet !== null) clearSimUsdcClaimInMemory(simWallet); else _faucetClaims.delete(rateKey);
  return withTimeout(releaseFaucetClaimStrict(sb, { wallet: wallet.toBase58(), fundType: "usdc", claimedAtOrBefore: new Date(tx.blockTime * 1000).toISOString() }), 3_000);
}

export const dynamic = "force-dynamic";

// Use NEXT_PUBLIC_DEFAULT_NETWORK — canonical network env var (GH#1380, aligned with auto-fund fix in PR #1379)
const NETWORK =
  process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() ??
  process.env.NEXT_PUBLIC_SOLANA_NETWORK;

const USDC_MINT_AMOUNT = 10_000_000_000; // 10,000 USDC (6 decimals)
const SOL_AIRDROP_AMOUNT = 2 * LAMPORTS_PER_SOL; // 2 SOL
const RATE_LIMIT_HOURS = 24;

// Public devnet RPCs for requestAirdrop (private RPC may reject airdrop requests).
// GH#1764: two endpoints — if primary fails with a transient/retryable error, try fallback.
const DEVNET_RPC_POOL = [
  "https://api.devnet.solana.com",
  "https://rpc.ankr.com/solana_devnet",
];

/**
 * The devnet test-USDC mint authority never changes, so after one good read it is kept in process memory
 * (long TTL). A throttled RPC then cannot stop a fresh wallet from being funded.
 */
const MINT_AUTHORITY_TTL_MS = 24 * 60 * 60 * 1000;
const mintAuthorityCache = new Map<string, { authority: string | null; at: number }>();

/**
 * RC8.5: the RPC phases of one request (authority read, SOL airdrop) share ONE budget: this deadline, and ONE retry
 * layer (withRateLimitRetry). The connections are built with disableRetryOnRateLimit so web3.js's own 429 retry does not
 * stack on ours (it allowed ~15 upstream calls and ~48 s per request). maxDuration leaves room for the mint itself.
 */
export const maxDuration = 30;
export const FAUCET_RPC_DEADLINE_MS = 15_000;
/**
 * RC9 (council r2 #3): ONE deadline for the whole route (DB gate, authority read, USDC mint, airdrop) that sits below
 * maxDuration with 8 s of margin, so the platform never kills a request mid-flight: a killed request could not give its
 * claim back (24 h lockout with no USDC). The DB gate is capped at FAUCET_GATE_TIMEOUT_MS and the RPC phases' own
 * 15 s budget starts after it (they still end at the route deadline at the latest).
 */
export const FAUCET_ROUTE_DEADLINE_MS = 22_000;
export const FAUCET_GATE_TIMEOUT_MS = 4_000;
/** After a send whose confirm ran out of time: one bounded status look (22 s + 3 s < maxDuration 30). */
const FAUCET_STATUS_LOOK_MS = 3_000;

/** The RPC answered the send with a refusal (preflight / simulation failure): the tx was not accepted, nothing is in flight. */
function isDefiniteSendRefusal(e: unknown): boolean {
  const m = String((e as Error)?.message ?? "");
  return /simulation failed|failed to send transaction|preflight|blockhash not found|custom program error/i.test(m);
}

/** Wrap a promise with a timeout; rejects after `ms` milliseconds. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), Math.max(1, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * RC12 (council r3 #3): "check again" for a send whose confirmation we did not see. GET /api/faucet?signature=<sig> looks the
 * signature up once (bounded) and answers landed | failed | unknown. Read-only; it never mints. When the chain shows the mint FAILED (confirmed or finalized, never processed) it gives the claim back and says so: `released`.
 */
export async function GET(req: NextRequest) {
  const signature = req.nextUrl.searchParams.get("signature") ?? "";
  let valid = false;
  try { valid = bs58.decode(signature).length === 64; } catch { valid = false; }
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  try {
    const st = await withTimeout(getServerConnection("confirmed").getSignatureStatus(signature, { searchTransactionHistory: true }), 5_000);
    const v = st.value;
    if (!v) return NextResponse.json({ status: "unknown" }, { headers: { "Cache-Control": "no-store" } });
    if (v.err) {
      const final = v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized";
      let released = false;
      let releaseError = false;
      if (final) {
        try { released = await _releaseFailedMint(signature, req.nextUrl.searchParams.get("wallet")); } catch { releaseError = true; }
      }
      return NextResponse.json({ status: "failed", released, ...(releaseError ? { releaseError: true } : {}) }, { headers: { "Cache-Control": "no-store" } });
    }
    const landed = v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized";
    return NextResponse.json({ status: landed ? "landed" : "unknown" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ status: "unknown" }, { headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(req: NextRequest) {
  const routeDeadlineAt = Date.now() + FAUCET_ROUTE_DEADLINE_MS;
  // Starts after the DB gate (reassigned below); until then it is capped by the route deadline.
  let rpcDeadlineAt = Math.min(Date.now() + FAUCET_RPC_DEADLINE_MS, routeDeadlineAt);
  const routeLeftMs = () => Math.max(1, routeDeadlineAt - Date.now());
  const rpcLeftMs = () => Math.max(1, rpcDeadlineAt - Date.now());
  /**
   * GH#2600: gives back the Supabase faucet claim reserved by tryFaucetGate when
   * this request funds nothing.
   *
   * Every RETURN after the gate already releases (the manual `if (supabase &&
   * gate.claimId) { ... }` blocks below), and the mint tx's own catch releases
   * then rethrows. But four USDC-path statements between the gate and that tx
   * try/catch are unwrapped: getConfig(), `new PublicKey(usdcMintAddr)`,
   * `new PublicKey(mintSigner.publicKey())`, and getServerConnection() — a THROW
   * from any of them (a malformed env value, for instance) fell straight to this
   * function's outer catch, which never released. Same defect class as #2597.
   *
   * Armed once the gate reserves, self-disarming (safe to call from more than one
   * place — an existing manual release AND the outer catch, redundantly), and
   * disarmed for good the instant a claim is legitimately spent, so a later throw
   * can never claw back a claim that funded the wallet. Releasing an
   * already-spent claim would let a wallet immediately re-request and double-fund
   * from the shared DEVNET_MINT_AUTHORITY_KEYPAIR — worse than the leak this fixes.
   */
  let releaseGateClaimOnExit: (() => Promise<void>) | null = null;
  // N4: per-wallet in-flight lock (layer 1) for Sim-USDC claims, held for the whole request.
  let releaseClaimLock: (() => void) | null = null;

  try {
    if (NETWORK !== "devnet") {
      return NextResponse.json(
        { error: "Faucet only available on devnet" },
        { status: 403 },
      );
    }

    // SEC: per-IP rate limit. The per-wallet gate below is trivially bypassed
    // with fresh keypairs, and every mint/airdrop spends the shared
    // DEVNET_MINT_AUTHORITY_KEYPAIR — bound the drain per IP (shared across the
    // fund endpoints).
    const fundRl = await checkFundRateLimit(getClientIp(req));
    if (!fundRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please slow down and try again shortly." },
        { status: 429, headers: { "Retry-After": String(fundRl.retryAfter) } },
      );
    }

    // GH#1820: wrap req.json() so empty/non-JSON bodies return 400 instead of 500.
    // Next.js throws a SyntaxError (or similar) when the body is absent or malformed.
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Request body must be valid JSON with fields: wallet (string), type ('sol' | 'usdc')" },
        { status: 400 },
      );
    }
    const walletAddress = body?.wallet;

    // GH#1399: Validate type before coercing — unknown types must return 400,
    // not silently fall through to the USDC mint path.
    // GH#1815: type is now required — missing type must also return 400 (not
    // silently default to "usdc" and crash with TokenOwnerOffCurveError).
    // Normalize type parameter: trim whitespace and lowercase before validation
    const rawType = body?.type;
    const normalizedType =
      typeof rawType === "string" ? rawType.trim().toLowerCase() : undefined;
    if (normalizedType === undefined) {
      return NextResponse.json(
        { error: "Missing required field: type. Must be \"sol\" or \"usdc\"" },
        { status: 400 },
      );
    }
    if (normalizedType !== "sol" && normalizedType !== "usdc") {
      return NextResponse.json(
        { error: "Invalid type. Use 'sol' or 'usdc'" },
        { status: 400 },
      );
    }
    const type: "sol" | "usdc" = normalizedType;

    if (!walletAddress || typeof walletAddress !== "string") {
      return NextResponse.json(
        { error: "Missing wallet address" },
        { status: 400 },
      );
    }

    let walletPk: PublicKey;
    try {
      walletPk = new PublicKey(walletAddress);
    } catch {
      return NextResponse.json(
        { error: "Invalid wallet address" },
        { status: 400 },
      );
    }

    // N4 layer 1: one in-flight Sim-USDC claim per wallet on this instance (shared with /api/playground/faucet).
    if (type === "usdc") {
      releaseClaimLock = tryAcquireClaimLock(walletAddress);
      if (!releaseClaimLock) {
        return NextResponse.json(
          { error: SIM_USDC_CLAIM_IN_PROGRESS, funded: false, nextClaimAt: null },
          { status: 429 },
        );
      }
    }

    // Rate limit: DB-backed when Supabase available, in-memory fallback otherwise.
    let supabase: ReturnType<typeof import("@/lib/supabase").getServiceClient> | null = null;
    let gate: { allowed: boolean; nextClaimAt: string | null; claimId?: number } = { allowed: true, nextClaimAt: null };
    const rateKey = `${walletAddress}:${type}`;
    // R3 M8: true when no durable gate answered; the Sim-USDC limit then also comes from chain history.
    let durableGateUnavailable = false;
    try {
      const sbMod = await import("@/lib/supabase");
      const gateMod = await import("@/lib/faucet-rate-gate");
      supabase = sbMod.getServiceClient();
      const gateCall = gateMod.tryFaucetGate(supabase, walletAddress, type);
      try {
        gate = await withTimeout(gateCall, FAUCET_GATE_TIMEOUT_MS);
      } catch (gateErr) {
        // RC12 (council r3 #3b): the insert can still commit after the cap. This request goes on without that claim
        // (in-memory limiter + on-chain marker), so give the late claim back by id instead of locking the wallet for 24 h.
        const lateSb = supabase;
        void gateCall.then(async (late) => {
          if (late?.allowed && late.claimId != null) await gateMod.releaseFaucetClaim(lateSb, late.claimId);
        }).catch(() => { /* best-effort */ });
        throw gateErr;
      }
    } catch {
      // Supabase unavailable — use in-memory limiter
      durableGateUnavailable = true;
      const { limited, nextClaimAt } = _faucetIsLimited(rateKey);
      gate = { allowed: !limited, nextClaimAt };
    }

    // RC9: the RPC budget starts here, after the DB gate (a slow gate no longer eats the RPC phases), capped by the route deadline.
    rpcDeadlineAt = Math.min(Date.now() + FAUCET_RPC_DEADLINE_MS, routeDeadlineAt);

    if (!gate.allowed) {
      const alreadyClaimed = type === "usdc" ? SIM_USDC_ALREADY_CLAIMED : "Already claimed in the last 24 hours";
      return NextResponse.json(
        {
          error: alreadyClaimed,
          funded: false,
          nextClaimAt: gate.nextClaimAt,
        },
        { status: 429 },
      );
    }

    // `gate.claimId` is only set when the Supabase path actually reserved a slot —
    // NOT whenever `supabase` is non-null. The catch above can leave a stale
    // truthy `supabase` (assigned before the throwing tryFaucetGate call) while
    // `gate` was reassigned from the in-memory fallback, which reserves nothing
    // and carries no claimId. Arming on `supabase` alone would build a closure
    // that deletes by `id = undefined`.
    if (supabase && gate.claimId != null) {
      const claimId = gate.claimId;
      const sb = supabase;
      // Self-disarming: at most one delete per request however many exits reach it.
      let outstanding = true;
      releaseGateClaimOnExit = async () => {
        if (!outstanding) return;
        outstanding = false;
        try {
          const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate");
          // Bounded: supabase-js uses fetch with no default timeout, and the
          // try/catch below catches rejections, not hangs.
          await withTimeout(releaseFaucetClaim(sb, claimId), 3_000);
        } catch (releaseErr) {
          console.warn("[faucet] failed to release faucet claim:", releaseErr);
        }
      };
    }

    // ── SOL airdrop path ──────────────────────────────────────────────────────
    if (type === "sol") {
      // GH#1764: try each RPC in DEVNET_RPC_POOL. If a request hits a transient/
      // retryable error, fall through to the next endpoint. If all RPCs are
      // exhausted, release the gate and return 503. Rate-limit responses (429)
      // abort immediately — trying another endpoint won't help for per-wallet limits.
      let sig: string | null = null;
      let lastRateLimitMsg: string | null = null;
      let lastTransientMsg: string | null = null;
      let fatalErr: unknown = null;

      // UX WP-10 (FA-1): the server wallet first, within its limits (lib/server-sol-faucet.ts:
      // balance-aware top-up to 0.05 SOL, one per wallet per day, a global daily budget, 3 per IP
      // per hour); the public airdrop below is the fallback, as before.
      // Env check first: without the key, no server connection is even built.
      const grant: ServerSolGrant = getSolFaucetSigner()
        ? await grantServerSol({ connection: getServerConnection("confirmed"), db: supabase, to: walletPk, ip: getClientIp(req) })
        : { status: "skipped", reason: "disabled" };
      if (grant.status === "sent" || grant.status === "funded") {
        if (grant.status === "funded") {
          // Re-review I-C: nothing was sent, so the wallet's claim is not spent: give it back
          // and record nothing.
          await releaseGateClaimOnExit?.();
        } else {
          _faucetRecord(rateKey);
        }
        releaseGateClaimOnExit = null;
        return NextResponse.json({
          funded: true,
          sol_airdropped: grant.status === "sent",
          sol_source: "server",
          // I-3: the true amount (0 when the wallet already had enough).
          sol_amount: grant.lamports / LAMPORTS_PER_SOL,
          ...(grant.status === "sent" ? { signature: grant.signature } : {}),
          nextClaimAt: new Date(Date.now() + RATE_LIMIT_HOURS * 60 * 60 * 1000).toISOString(),
        });
      }
      if (grant.status === "pending") {
        // L-1: broadcast with an unknown outcome counts as SPENT: keep the claim, never re-send.
        releaseGateClaimOnExit = null;
        _faucetRecord(rateKey);
        return NextResponse.json(
          {
            error: "Your test SOL is on its way but not confirmed yet. Check your balance in a minute before trying again.",
            pending: true,
            retryable: false,
            signature: grant.signature,
          },
          { status: 503 },
        );
      }

      for (const rpcUrl of DEVNET_RPC_POOL) {
        if (Date.now() >= rpcDeadlineAt) { lastTransientMsg = lastTransientMsg ?? "faucet deadline reached (timeout)"; break; }
        const pubConn = new Connection(rpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
        try {
          // A 429 is retried with backoff (the shared IP bucket drains in seconds); only then is it a rate limit.
          // One deadline over request + confirm (the confirm result is still checked inside, GH#2517).
          sig = await withTimeout(
            (async () => {
              const s = await withRateLimitRetry(() => pubConn.requestAirdrop(walletPk, SOL_AIRDROP_AMOUNT), { deadlineAt: rpcDeadlineAt });
              sig = s;
              const confirmation = await pubConn.confirmTransaction(s, "confirmed");
              assertSuccessfulConfirmation(confirmation, "SOL airdrop");
              return s;
            })(),
            rpcLeftMs(),
          );

          break; // success — exit loop
        } catch (airdropErr) {
          // GH#1474: fall back to toString() when .message is empty
          const msg =
            airdropErr instanceof Error
              ? airdropErr.message || airdropErr.toString() || "Airdrop failed"
              : String(airdropErr) || "Airdrop failed";

          // Detect Solana devnet RPC rate-limit responses.
          // The public devnet faucet returns "429 Too Many Requests", "airdrop request limit",
          // or similar strings when the wallet or IP has exceeded the daily drip.
          const isRateLimit =
            /429|too many requests|rate.?limit|airdrop.*limit|limit.*airdrop/i.test(msg);
          if (isRateLimit) {
            // Per-wallet rate limits apply across all public RPCs — bail out immediately.
            lastRateLimitMsg = msg;
            break;
          }

          // GH#1392 / GH#1764: transient failures — try next RPC.
          // Extended pattern covers ETIMEDOUT, ENOTFOUND, ECONNRESET, EHOSTUNREACH,
          // "network changed", "fetch failed", and other Node.js socket-level errors.
          // GH#1776: superstruct "satisfy a union" errors indicate the RPC returned an
          // unexpected response format — treat as transient so we try the next endpoint.
          const isTransient =
            /internal error|service unavailable|timeout|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|EHOSTUNREACH|network.*changed|fetch failed|socket hang up|satisfy a union|superstruct/i.test(
              msg,
            );
          if (isTransient) {
            lastTransientMsg = msg;
            sig = null; // ensure we don't use a partial sig
            continue; // try next RPC
          }

          // Non-transient, non-rate-limit error — record and stop trying
          fatalErr = airdropErr;
          sig = null;
          break;
        }
      }

      // ── Post-loop: evaluate outcome ──────────────────────────────────────
      if (lastRateLimitMsg !== null) {
        // Release gate so user can retry after RPC rate limit clears
        if (supabase && gate.claimId) {
          try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ }
        }
        const rpcRateLimitNextClaimAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        return NextResponse.json(
          {
            error: "SOL airdrop rate limit reached — Solana devnet limits 1 airdrop per wallet per day. Try again tomorrow or use https://faucet.solana.com.",
            retryable: false,
            nextClaimAt: rpcRateLimitNextClaimAt,
            rpcRateLimited: true,
          },
          { status: 429 },
        );
      }

      if (sig === null && (lastTransientMsg !== null || fatalErr !== null)) {
        if (fatalErr !== null) {
          if (supabase && gate.claimId) {
            try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ }
          }
          Sentry.captureException(fatalErr, { tags: { endpoint: "/api/faucet", type: "sol" }, extra: { walletAddress } });
          return NextResponse.json({ error: "SOL airdrop failed. Please try again later." }, { status: 500 });
        }
        if (supabase && gate.claimId) {
          try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ }
        }
        return NextResponse.json(
          { error: "Solana devnet temporarily unavailable. Please retry in a few minutes.", retryable: true },
          { status: 503 },
        );
      }

      // GH#2600: the claim was SPENT on an airdrop that landed, so it must not be
      // given back — disarm before anything else here can throw.
      releaseGateClaimOnExit = null;

      // Record in-memory + analytics (analytics-only, best-effort)
      _faucetRecord(rateKey);
      if (supabase) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (supabase as any).from("auto_fund_log").insert({ wallet: walletAddress, sol_airdropped: true, usdc_minted: false });
        } catch { /* analytics-only, skip */ }
      }

      return NextResponse.json({
        funded: true,
        sol_airdropped: true,
        sol_amount: SOL_AIRDROP_AMOUNT / LAMPORTS_PER_SOL,
        signature: sig!,
        nextClaimAt: new Date(
          Date.now() + RATE_LIMIT_HOURS * 60 * 60 * 1000,
        ).toISOString(),
      });
    }

    // ── USDC mint path ────────────────────────────────────────────────────────

    // Load configuration
    const cfg = getConfig();
    const usdcMintAddr = (cfg as Record<string, unknown>).testUsdcMint as
      | string
      | undefined;

    if (!usdcMintAddr) {
      if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
      return NextResponse.json(
        { error: "Test USDC mint not configured" },
        { status: 500 },
      );
    }

    const usdcMint = new PublicKey(usdcMintAddr);

    // Load sealed mint authority signer (GH#1382: replaces raw Keypair.fromSecretKey)
    const mintSigner = getDevnetMintSigner();
    if (!mintSigner) {
      if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
      return NextResponse.json(
        { error: "Server not configured for token minting. Please contact support." },
        { status: 500 },
      );
    }

    const mintAuthPk = new PublicKey(mintSigner.publicKey());
    const connection = getServerConnection("confirmed");
    // The authority read has its own single retry layer + deadline (RC8.5): no web3.js 429 retry under it.
    const readConnection = getServerConnection("confirmed", { disableRetryOnRateLimit: true });

    // On-chain authority check: verify our signer matches the mint's authority
    // before attempting MintTo. Returns 400 (not 500) on mismatch so callers
    // can distinguish a config error from a transient failure.
    try {
      const cached = mintAuthorityCache.get(usdcMintAddr);
      let onChainAuthorityB58: string | null | undefined; // undefined = not read
      if (cached && Date.now() - cached.at < MINT_AUTHORITY_TTL_MS) {
        onChainAuthorityB58 = cached.authority;
      } else {
        let mintInfo;
        try {
          mintInfo = await withTimeout(withRateLimitRetry(() => readConnection.getAccountInfo(usdcMint), { deadlineAt: rpcDeadlineAt }), rpcLeftMs());
        } catch (readErr) {
          if (!isRateLimitError(readErr) && !/timed out after/i.test(String((readErr as Error)?.message))) throw readErr;
          // Still throttled after the retries: the signer is the expected authority (an optional
          // FAUCET_EXPECTED_MINT_AUTHORITY overrides it) and the mint tx itself fails on chain if it is wrong.
          const expected = process.env.FAUCET_EXPECTED_MINT_AUTHORITY?.trim() || mintAuthPk.toBase58();
          console.warn("[faucet] mint authority read rate-limited; using the configured expected authority");
          onChainAuthorityB58 = expected;
          mintInfo = undefined;
        }
        if (mintInfo !== undefined) {
          if (!mintInfo) {
            if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
            return NextResponse.json(
              { error: `Test USDC mint ${usdcMintAddr} does not exist on devnet` },
              { status: 500 },
            );
          }
          // SPL Token mint layout: bytes 0-3 coption(u32), bytes 4-35 mint_authority (32 bytes)
          const mintData = new Uint8Array(mintInfo.data);
          if (mintData.length >= 36) {
            const hasAuthority =
              new DataView(mintData.buffer, mintData.byteOffset).getUint32(0, true) === 1;
            onChainAuthorityB58 = hasAuthority ? new PublicKey(mintData.slice(4, 36)).toBase58() : null;
            mintAuthorityCache.set(usdcMintAddr, { authority: onChainAuthorityB58, at: Date.now() });
          }
        }
      }
      if (onChainAuthorityB58 !== undefined) {
        if (onChainAuthorityB58 === null) {
          if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
          return NextResponse.json(
            { error: "Test USDC mint has no mint authority (fixed supply)" },
            { status: 500 },
          );
        }
        if (onChainAuthorityB58 !== mintAuthPk.toBase58()) {
          Sentry.captureException(
            new Error(
              `faucet: mint authority mismatch — on-chain ${onChainAuthorityB58}, signer ${mintAuthPk.toBase58()}`,
            ),
            { tags: { endpoint: "/api/faucet", step: "authority_check" } },
          );
          if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
          return NextResponse.json(
            {
              error: "Cannot mint tokens: server signing key does not match the on-chain mint authority.",
              hint: "authority_mismatch",
            },
            { status: 400 },
          );
        }
      }
    } catch (authErr) {
      // RPC error during check — surface as 503 (retryable)
      const msg = authErr instanceof Error ? authErr.message : String(authErr);
      console.warn("[faucet] mint authority check failed:", msg);
      Sentry.captureException(authErr, {
        tags: { endpoint: "/api/faucet", step: "authority_check" },
        extra: { walletAddress },
      });
      if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
      return NextResponse.json(
        { error: "Could not verify mint authority due to RPC error. Please retry.", retryable: true },
        { status: 503 },
      );
    }

    // R3 M8: no durable gate, so the per-process map above is not enough (it resets on every cold start and
    // per instance). Refuse a wallet whose Sim-USDC ATA shows a recent faucet-paid tx; fail closed if the chain
    // cannot be read. Nothing is reserved yet, so there is nothing to release.
    if (durableGateUnavailable) {
      try {
        const claimedUntil = await withTimeout(findRecentOnchainClaim(
          connection,
          await getAssociatedTokenAddress(usdcMint, walletPk),
          mintAuthPk.toBase58(),
        ), routeLeftMs());
        if (claimedUntil) {
          return NextResponse.json(
            { error: SIM_USDC_ALREADY_CLAIMED, funded: false, nextClaimAt: claimedUntil },
            { status: 429 },
          );
        }
      } catch (verifyErr) {
        Sentry.captureException(verifyErr, {
          tags: { endpoint: "/api/faucet", step: "onchain_claim_check" },
          extra: { walletAddress },
        });
        return NextResponse.json(onchainClaimCheckFailure(verifyErr), { status: 503 },
        );
      }
    }

    // Build, send, confirm on-chain first. If anything fails before the send, release the faucet gate so the
    // user is not locked out for 24h with no tokens. EVERY call here is raced against the route deadline (RC9).
    let sig = "";
    // RC12: true from the moment the signed tx is handed to the RPC until the RPC answers with a refusal.
    let sendStarted = false;
    // N4 layer 2: no durable gate => marker account create first in the tx (see lib/sim-usdc-claim-guard.ts).
    let markerCount = 0;
    const step = <T,>(p: Promise<T>): Promise<T> => withTimeout(p, routeLeftMs());
    const isDeadline = (e: unknown) => /timed out after/i.test(String((e as Error)?.message));
    try {
      const ata = await getAssociatedTokenAddress(usdcMint, walletPk);
      const tx = new Transaction();
      if (durableGateUnavailable) {
        const markerIxs = await buildClaimMarkerInstructions(mintAuthPk, walletAddress);
        markerCount = markerIxs.length;
        for (const ix of markerIxs) tx.add(ix);
      }

      let ataExists = false;
      try {
        await step(getAccount(connection, ata));
        ataExists = true;
      } catch (e) {
        if (isDeadline(e)) throw e;
        // ATA not found — will be created in tx
      }

      if (!ataExists) {
        tx.add(
          createAssociatedTokenAccountInstruction(
            mintAuthPk,
            ata,
            walletPk,
            usdcMint,
          ),
        );
      }

      tx.add(
        createMintToInstruction(usdcMint, ata, mintAuthPk, USDC_MINT_AMOUNT),
      );

      const { blockhash, lastValidBlockHeight } =
        await step(withRateLimitRetry(() => connection.getLatestBlockhash("confirmed"), { deadlineAt: routeDeadlineAt }));
      tx.recentBlockhash = blockhash;
      tx.feePayer = mintAuthPk;

      const signedTx = mintSigner.signTransaction(tx);
      const raw = (signedTx as Transaction).serialize();
      // RC12 (council r3 #3a): the signature is known from the signed bytes BEFORE the send, so a deadline that fires while
      // the send is in flight still has a signature to report and a claim to keep (the tx can land after we stop waiting).
      const presig = (signedTx as Transaction).signature;
      if (presig) sig = bs58.encode(presig);
      sendStarted = true;
      // Re-sending the same signed bytes is idempotent, so a 429 retry cannot double-mint.
      try {
        sig = await step(withRateLimitRetry(() => connection.sendRawTransaction(raw), { deadlineAt: routeDeadlineAt }));
      } catch (sendErr) {
        // The RPC ANSWERED with a refusal (rate limit, preflight/simulation failure): the tx was not accepted.
        // Anything else (timeout, dropped socket) leaves the outcome unknown, and stays "sent".
        if (isRateLimitError(sendErr) || isDefiniteSendRefusal(sendErr)) { sendStarted = false; sig = ""; }
        throw sendErr;
      }
      try {
        assertSuccessfulConfirmation(
          await step(connection.confirmTransaction(
            { signature: sig, blockhash, lastValidBlockHeight },
            "confirmed",
          )),
          "USDC faucet mint",
        );
      } catch (confirmErr) {
        // The chain answered and the tx FAILED (confirmed with an execution error): nothing minted, so not a pending send.
        if (/confirmed but failed on-chain/.test(String((confirmErr as Error)?.message))) sendStarted = false;
        // The devnet RPC can be slow to reflect confirmation, so
        // confirmTransaction may throw "block height exceeded" even though the
        // mint actually landed — a false negative that would show the user an
        // error and burn their 24h rate-limit claim despite receiving tokens.
        // Re-check the signature status directly before declaring failure.
        const status = await withTimeout(
          connection.getSignatureStatus(sig, { searchTransactionHistory: true }),
          FAUCET_STATUS_LOOK_MS,
        );
        const s = status.value;
        const landed =
          !!s &&
          !s.err &&
          (s.confirmationStatus === "confirmed" ||
            s.confirmationStatus === "finalized");
        // The chain answered and the tx FAILED: nothing minted, so this is not a pending send.
        if (s?.err) sendStarted = false;
        if (!landed) throw confirmErr;
        // else: the mint confirmed on re-check — fall through to success.
      }
    } catch (chainErr) {
      if (markerCount > 0 && isClaimMarkerCollision(chainErr, markerCount)) {
        // Marker exists: another claim for this wallet and UTC day already landed; this tx minted nothing.
        return NextResponse.json(
          {
            error: SIM_USDC_ALREADY_CLAIMED,
            funded: false,
            nextClaimAt: new Date((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000).toISOString(),
          },
          { status: 429 },
        );
      }
      if (sendStarted) {
        // RC12 (council r3 #3a/#3c): broadcast, outcome unknown (deadline, or a failed status look such as a 429): count it as
        // SPENT (it very likely lands), never re-send, never give the claim back, never say "nothing was sent".
        releaseGateClaimOnExit = null;
        _faucetRecord(rateKey);
        if (sig) _rememberPendingMint(sig, rateKey, gate.claimId);
        return NextResponse.json(
          {
            error: "Your test USDC was sent but is not confirmed yet. Check your balance in a minute before trying again.",
            funded: false,
            pending: true,
            retryable: false,
            ...(sig ? { signature: sig, checkAgain: `/api/faucet?signature=${sig}` } : {}),
          },
          { status: 202 },
        );
      }
      if (isDeadline(chainErr)) {
        // Nothing was sent: give the claim back so this does not cost the 24 h lockout.
        await releaseGateClaimOnExit?.();
        return NextResponse.json(
          { error: "Devnet is slow right now and the request did not finish. Your claim was not used up; try again in a moment.", funded: false, retryable: true },
          { status: 503 },
        );
      }
      if (supabase && gate.claimId) { try { const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate"); await releaseFaucetClaim(supabase, gate.claimId); } catch { /* best-effort */ } }
      throw chainErr;
    }

    // GH#2600: the claim was SPENT on a mint that landed, so it must not be given
    // back — disarm before anything else here can throw.
    releaseGateClaimOnExit = null;

    // Record in-memory + analytics (best-effort)
    _faucetRecord(rateKey);
    if (supabase) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("auto_fund_log").insert({ wallet: walletAddress, sol_airdropped: false, usdc_minted: true });
      } catch (logErr) {
        Sentry.captureException(logErr, { tags: { endpoint: "/api/faucet", type: "usdc", step: "auto_fund_log" }, extra: { walletAddress } });
      }
    }

    const nextClaimAt = new Date(
      Date.now() + RATE_LIMIT_HOURS * 60 * 60 * 1000,
    ).toISOString();

    return NextResponse.json({
      funded: true,
      usdc_minted: true,
      usdc_amount: USDC_MINT_AMOUNT / 1_000_000,
      signature: sig,
      nextClaimAt,
    });
  } catch (error) {
    // GH#2600: any throw between the gate reserving and a landed fund also gives
    // the claim back. Self-disarming, so this is a no-op when an existing manual
    // release above already fired (a redundant delete-by-id is a harmless no-op —
    // Postgres never reuses a BIGSERIAL id), and it never fires once funding
    // succeeded (disarmed above).
    try {
      await releaseGateClaimOnExit?.();
    } catch {
      /* best-effort */
    }
    Sentry.captureException(error, {
      tags: { endpoint: "/api/faucet", method: "POST" },
    });
    // UX WP-10 AC3: raw internal text (which can name env vars) stays in the server log.
    console.error("[faucet] failed:", error instanceof Error ? error.message || String(error) : String(error));
    return NextResponse.json({ error: "Something went wrong and nothing was sent. Try again in a moment." }, { status: 500 });
  } finally {
    releaseClaimLock?.();
  }
}
