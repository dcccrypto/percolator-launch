/**
 * PERC-744: Devnet Pre-Fund API
 *
 * POST /api/devnet-pre-fund
 * Body: { mintAddress: string, walletAddress: string,
 *          lpCollateral?: string, insuranceAmount?: string }   // atomic units
 *
 * Mints enough tokens of a given devnet mint to a wallet so it can
 * cover the vault seed deposit (MIN_INIT_MARKET_SEED = 500_000_000 raw)
 * plus a reasonable buffer.
 *
 * Only callable on devnet. Global rate limiting (120 req/min/IP) is handled
 * by middleware.ts. mintAddress must be in DEVNET_ALLOWED_MINTS env var.
 *
 * H3: balance is checked BEFORE the 1h per-wallet-per-mint rate gate is consulted.
 * A single wizard launch calls this endpoint up to 3× (vault seed, LP collateral,
 * insurance top-up) for the SAME wallet + SAME shared sim-USDC mint, so they'd
 * otherwise collide on one gate claim. Sufficient-balance is a 200 no-op that never
 * touches the gate; the gate is only consulted/consumed right before an actual mint.
 *
 * Requires: DEVNET_MINT_AUTHORITY_KEYPAIR env var (JSON secret key bytes)
 * — the keypair must be the mint authority for the given mint.
 */

import { goneHere } from "@/lib/old-routes";
import { NextRequest, NextResponse } from "next/server";
// ONE definition of what a launch costs, shared with this route's tests so a
// test can no longer mirror a stale copy of it. See lib/prefund-requirement.ts.
import {
  DEFAULT_INSURANCE_AMOUNT,
  DEFAULT_LP_COLLATERAL,
  MAX_FUNDABLE_REQUIREMENT,
  fundAmountFor,
  fundingRequirement,
  parseAtomicAmount,
  PREFUND_WINDOW_MS,
} from "@/lib/prefund-requirement";
import { getClientIp } from "@/lib/get-client-ip";
import { checkFundRateLimit } from "@/lib/fund-ip-rate-limit";
import {
  Keypair,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAccount,
  getMint,
} from "@solana/spl-token";
import { getConfig } from "@/lib/config";
import { DEVNET_GENESIS_HASH } from "@/lib/v22/devnet-guard";
import {
  getServerConnection,
  sendAndConfirmServerTx,
  ServerSignatureTimeoutError,
} from "@/lib/server-rpc";
import * as Sentry from "@sentry/nextjs";
// GH#2335: the fallback limiter used when Supabase is unavailable must itself be
// cross-instance safe — a module-level Map is per-lambda-instance on Vercel and lets
// concurrent requests on different instances all pass the "not limited" check. This
// store is Vercel Blob-backed (same pattern as playground-nonce-store.ts), so all
// instances share one durable view of outstanding claims.
import { reserveClaim, releaseClaim, peekClaim, PREFUND_CLAIM_TTL_MS } from "@/lib/prefund-claim-store";

export const dynamic = "force-dynamic";

/**
 * S3-C5 (fix-all 2026-10-18): this endpoint mints with a server key, so it is refused
 * unless the cluster is devnet. Two independent checks, both fail-closed:
 *   1. the deployment network env (canonical var first, legacy fallback; unset =
 *      refused) — the old ALLOW_MIRROR_MINTS=true bypass of this check is removed;
 *   2. the genesis hash of the SAME connection the mint is sent on (previously only
 *      getConfig().rpcUrl was checked, a different connection from the sender).
 * Read per request, not at module load.
 */
function deploymentNetwork(): string | undefined {
  return (
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() ??
    process.env.NEXT_PUBLIC_SOLANA_NETWORK?.trim()
  );
}

/** Endpoints whose genesis hash has been proven to be devnet (positive verdicts only). */
const provenDevnetEndpoints = new Set<string>();

async function senderIsDevnet(connection: Connection): Promise<boolean> {
  const key = connection.rpcEndpoint;
  if (key && provenDevnetEndpoints.has(key)) return true;
  try {
    const hash = await withTimeout(connection.getGenesisHash(), 8_000);
    if (hash !== DEVNET_GENESIS_HASH) return false;
    if (key) provenDevnetEndpoints.add(key);
    return true;
  } catch {
    return false; // unproven = refused
  }
}

/**
 * Allowlist of devnet mint addresses this endpoint may fund.
 * Set DEVNET_ALLOWED_MINTS as a comma-separated list in your env.
 * Requests for mints not on this list are rejected with 400.
 */
const DEVNET_ALLOWED_MINTS: Set<string> = new Set(
  (process.env.DEVNET_ALLOWED_MINTS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
);

/**
 * Emergency hardcoded allowlist of known-safe devnet mints.
 * Used as a fallback when the database is unavailable and no static allowlist is configured.
 * Only includes mints that are confirmed to be under our control on devnet.
 * Update this list as new confirmed safe devnet mints are created.
 */
const EMERGENCY_DEVNET_MINTS: Set<string> = new Set([
  // Sim-USDC — the canonical playground collateral mint (app/lib/config.ts testUsdcMint).
  // Every seeded market, the faucet, and the trade flow already collateralize in this mint;
  // the create-market wizard now does too (the old per-market "mirror mint" collateral model
  // is removed). Must always be permitted here regardless of Supabase/devnet_mints
  // availability — this is the one mint every new market's vault seed / LP deposit /
  // insurance top-up needs pre-funded.
  "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC", // Sim-USDC (testUsdcMint)
  // Mirror mints — mainnet tokens mirrored to devnet (the mirror-mint route is removed, #3473)
  // Last synced: 2026-03-28 from devnet_mints table
  "DJKjmSbWjhx925kuk1fS1BENCBnqXCfwUJjb9EKwSEnV", // Percolator (PERC)
  "J5XdjMKTboG6VE9VJjMDknqsZ7QfSxbS8PUzqt2rN48c", // USDC
  "8LiZdZjkgAee7528xwpLsFYDPzn2Dm828WsdwuhrHS2Q", // Wrapped SOL (SOL)
  "H526MxEigL5a4TFVShK8pDwYyeuciwbcnRq7M99X1KDx", // dogwifhat (WIF)
  "3xv6Xrx3Qt4AmT9yGrikEsCtYKaiet7eXXAiCmA24dks", // Jupiter (JUP)
  "CCPHprPU6RsT4KbwVRC5Gk21L3B7VFsPUZFxEjZS4SeC", // Bonk / BONK
  "VV43EZsULua48p5zbX25Eyd3LCNQK8E5XcHuGc4dN9H", // POPCAT
  "FXVgdySNqLD8YQxf5inGPLc6XLKNWbxazQaMPUm2zDGR", // Raydium (RAY)
  "CJUyV594JzJpK2BUakNpm6NbmCkhQoPJWkKjfKTvxJ3C", // BTC
  "JCuusH5o92KkZ9APSFx9W99k4afj4iEHFLu6S5Qx194c", // hey.lol (HEY)
  "CEaNDrt7GwBwpU8L6bFeYvJaDFUU3sqUQnBDcxLMSSVZ", // TXDex (TXD)
  "Eiti4oTMGw4aogh5BCiBk8a5Cy3ahz2QntJbFu71X1as", // 360noscope420blazeit (MLG)
  "651z3GyGhLXb2HGaovQcmNmyAnXfqaZh8FjXPbZM1C9L", // TAX
  "Ft57uS9bHXEXGFiLkaMkiTwJC7EjW2x4dAmqocWBPcot", // PumpLiquid
  "ECFLdZUjefn9wiD9QuRau7m23YgVfbZRBMxtNuKLXMEr", // Wendy's (WENDYS)
  "4YHaH1JjnNGQuEj7TXYxSyMQxze84FngTVbBD4tDfLnC", // FUEL
  "4Y2jDc5SLsmMoEcRJwM9F3T5sUBp8cxZm3vXZo6BsjBG", // $WIF
  "4dbDeRgHk6JPNJZaLLRZHHAWN7Sw1xwFK4cPdNivqHHx", // PEEP
  "EfaNUwzt6w2yXZPUDyfViZhVJpUDupvu3VUXtqHU9Ey8", // Downald
  "J2oQxrjVGj3mFPhYF32USbWh4B3vWqMMD6RWoUkQRP8S", // Fartcoin
  "Bqvnq5M8PmEBYLkH2yUVLe3FhzeimQuEh4CGgnxvnDG4", // MON
  "bT3YAz8kqgXDdPAoLhXjSLcsrxEQxvWDCM7oD2VhzZo", // FREEDOM
  "C1fiahWDErUeVpS8orrxHa1S8mHzsBk8oKUtbH4yWAfn", // PERP
  "cvicXbKJfL16W8ACKHcDtTKfoRZXWRLV9pwzq8YJqBs", // pedgy penguns
  "3kHuwDB8Gng7TuT2pxicWE9xfZgi1dL6Rofh9wsFmkqF", // The Black Ops
  "5BYf1gz3Hc9z27omvXijbXr9ihVV9RwHt1EAC94T7P6t", // COLLECTIBLE
  "E6Ndq3Fh6TXhgD5KMJphzVswRUKk7gxiQTvXqrNJmqfm", // PIXEL
  "4h7dM19A58876Q3aMUNugs6JkGHiGTWFHGbTUEifv8qN", // CL1
  "HUKrHYH8KYwpPz8DatHg6PJkikWDNCFDZQ5YpqEvntWj", // SMITH
  "FV7RUwUQYNeK4oL8g6HacUBaeqURJzUfmWNt4QsTpCn2", // SMORT
  "4ViuSYeVuU2ULikhZHKfBRYCbfzBrAGWBYthKZ4xZkUf", // RIGGED
  "4RvZT6qNGihXGiu9L4ZDyGK4AJxqzmRnmEoN8URTUtHe", // GROKIUS
  "6yEiTM4XYRLr2WsrsHegMXfp8w4EK3Hdw4HEi2mmZgjt", // shitcoin
]);

/** Wrap a promise with a timeout; rejects after `ms` milliseconds. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms),
    ),
  ]);
}

/**
 * GET /api/devnet-pre-fund?walletAddress=<pk>&mintAddress=<pk>
 *
 * Read-only status for the create wizard: would a launch's top-up (POST) be allowed for this wallet right now, and
 * would the /faucet claim? Reserves nothing. `known: false` = could not tell (the wizard then says it can't confirm).
 * Answer: { known, preFund: { available, nextClaimAt }, faucet: { available, nextClaimAt } | null }.
 *
 * It asks the POST's own gate with the POST's own arguments (gate key `devnet-pre-fund:<mint>`, the 1 h PREFUND_WINDOW_MS, and the Blob fallback
 * key `<wallet>:devnet-pre-fund:<mint>`), and takes the same split on a Supabase error: a missing table or no client falls back to the Blob store;
 * any other read error is `known: false` (the POST refuses on it, so "available" would be a wrong promise).
 *
 * `available` is NOT a promise that the POST will mint. These POST checks are not made here: the mint allowlist, the MAX_FUNDABLE_REQUIREMENT
 * ceiling, the sender's devnet genesis check, the per-IP fund rate limit, and whether the mint keypair parses. (Only the mint key being
 * configured at all is checked.) The wizard's collateral is always the allowlisted Sim-USDC and the ceiling has its own gate there, and a refused
 * POST ends the launch before anything is sent.
 */
export async function GET(req: NextRequest) {
  const gone = goneHere();
  if (gone) return gone;
  if (deploymentNetwork() !== "devnet") {
    return NextResponse.json({ error: "Only available on devnet" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const wallet = req.nextUrl.searchParams.get("walletAddress") ?? "";
  const mint = req.nextUrl.searchParams.get("mintAddress") ?? "";
  try {
    new PublicKey(wallet);
    new PublicKey(mint);
  } catch {
    return NextResponse.json({ error: "Invalid walletAddress or mintAddress" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const headers = { "Cache-Control": "no-store" };
  // No mint key configured: the top-up can never run.
  if (!process.env.DEVNET_MINT_AUTHORITY_KEYPAIR) {
    return NextResponse.json({ known: true, preFund: { available: false, nextClaimAt: null, reason: "disabled" }, faucet: null }, { headers });
  }
  const preFundType = `devnet-pre-fund:${mint}`;
  try {
    let preFund: { limited: boolean; nextClaimAt: string | null };
    let faucet: { limited: boolean; nextClaimAt: string | null } | null = null;
    try {
      const sbMod = await import("@/lib/supabase");
      const gateMod = await import("@/lib/faucet-rate-gate");
      const sb = sbMod.getServiceClient();
      preFund = await gateMod.peekFaucetGate(sb, wallet, preFundType, PREFUND_WINDOW_MS);
      try {
        faucet = await gateMod.peekFaucetGate(sb, wallet, "usdc");
      } catch {
        faucet = null; // the /faucet claim's state is unknown: the wizard does not hide its link for that
      }
    } catch (err) {
      // The table exists but could not be read: the POST refuses on that, so the answer is "unknown", not the (probably empty) Blob store's "available".
      if (err instanceof Error && err.name === "FaucetGateReadError") throw err;
      preFund = await peekClaim(`${wallet}:${preFundType}`);
    }
    return NextResponse.json(
      {
        known: true,
        preFund: { available: !preFund.limited, nextClaimAt: preFund.nextClaimAt },
        faucet: faucet ? { available: !faucet.limited, nextClaimAt: faucet.nextClaimAt } : null,
      },
      { headers },
    );
  } catch {
    return NextResponse.json({ known: false }, { status: 200, headers });
  }
}

export async function POST(req: NextRequest) {
  const gone = goneHere();
  if (gone) return gone;
  let releaseFallbackClaimOnError: (() => Promise<void>) | null = null;
  /**
   * Gives back the Supabase faucet claim reserved by tryFaucetGate (GH#2597).
   *
   * Declared out here, beside its Blob-claim counterpart, so the OUTER catch can
   * reach it. An earlier version of this fix declared it inside the try, which
   * meant the outer catch could not see it and every `throw` between arming and
   * the mint still leaked the claim — while the comment claimed otherwise.
   */
  let releaseGateClaimOnExit: (() => Promise<void>) | null = null;

  try {
    // S3-C5: devnet only, no bypass.
    if (deploymentNetwork() !== "devnet") {
      return NextResponse.json({ error: "Only available on devnet" }, { status: 403 });
    }

    const body = await req.json();
    const { mintAddress, walletAddress, lpCollateral, insuranceAmount } = body as {
      mintAddress?: string;
      walletAddress?: string;
      lpCollateral?: string;
      insuranceAmount?: string;
    };

    if (!mintAddress || !walletAddress) {
      return NextResponse.json(
        { error: "Missing mintAddress or walletAddress" },
        { status: 400 },
      );
    }

    // GH#2592: fund for the launch actually being attempted. A fixed total
    // cannot be right for more than one LP size, and the one it was right for
    // was mis-stated. Callers that send nothing get the old reference amounts,
    // now costed correctly.
    const lpAtoms = parseAtomicAmount(lpCollateral, DEFAULT_LP_COLLATERAL);
    const insuranceAtoms = parseAtomicAmount(insuranceAmount, DEFAULT_INSURANCE_AMOUNT);
    if (lpAtoms === null || insuranceAtoms === null) {
      return NextResponse.json(
        { error: "lpCollateral and insuranceAmount must be decimal integer strings of atomic units" },
        { status: 400 },
      );
    }

    // Floored at the default launch — a request may raise the funding target,
    // never lower it. See fundingRequirement().
    const fullRequirement = fundingRequirement(lpAtoms, insuranceAtoms);
    if (fullRequirement > MAX_FUNDABLE_REQUIREMENT) {
      // Refused, not clamped — see MAX_FUNDABLE_REQUIREMENT.
      return NextResponse.json(
        {
          error:
            `Launch requires ${fullRequirement} atomic units, above this faucet's ceiling of ` +
            `${MAX_FUNDABLE_REQUIREMENT}. Reduce LP collateral or fund the wallet manually.`,
          required: fullRequirement.toString(),
          maxFundable: MAX_FUNDABLE_REQUIREMENT.toString(),
        },
        { status: 400 },
      );
    }

    // Validate mintAddress: check static allowlist OR dynamic devnet_mints table.
    // #873 fix: ALWAYS check DB when no static allowlist is configured.
    // Previously, DEVNET_ALLOWED_MINTS.size === 0 short-circuited to mintPermitted=true,
    // skipping the DB lookup entirely. The DB is the real security gate — only server-owned
    // mints recorded in devnet_mints should be fundable.
    // On-chain getMint authority check remains the final gate; on-chain checks below
    // also catch any DB-level bypass (our keypair can only mint its own authority mints).
    let finallyPermitted: boolean;
    if (DEVNET_ALLOWED_MINTS.size > 0) {
      // Static allowlist present: approve immediately if matched, then fall through to DB
      if (DEVNET_ALLOWED_MINTS.has(mintAddress)) {
        finallyPermitted = true;
      } else {
        // Not in static list — check the devnet_mints table as fallback
        try {
          const { getServiceClient: _gsc } = await import("@/lib/supabase");
          const supabase = _gsc();
          const { data: mirrorRows, error: mirrorErr } = await supabase
            .from("devnet_mints")
            .select("devnet_mint")
            .eq("devnet_mint", mintAddress)
            .order("created_at", { ascending: false })
            .limit(1);
          if (mirrorErr) {
            Sentry.captureException(mirrorErr, {
              tags: { endpoint: "/api/devnet-pre-fund", phase: "dynamic-mint-check" },
            });
          }
          const mirrorRow = mirrorRows?.[0];
          // GH#1816: Explicit type guard — verify mirrorRow structure
          finallyPermitted = !!(
            mirrorRow &&
            typeof mirrorRow === "object" &&
            "devnet_mint" in mirrorRow &&
            typeof (mirrorRow as Record<string, unknown>).devnet_mint === "string"
          );
        } catch (e) {
          Sentry.captureException(e, {
            tags: { endpoint: "/api/devnet-pre-fund", phase: "dynamic-mint-check" },
          });
          // DB unavailable and not in static list: fall back to the emergency allowlist
          // (mirrors the `else` branch below) so Sim-USDC and other known-safe mints stay
          // fundable even when Supabase is down — otherwise every market creation on a
          // Supabase-less deployment hard-fails at "mintAddress not permitted".
          finallyPermitted = EMERGENCY_DEVNET_MINTS.has(mintAddress);
        }
      }
    } else {
      // #873: No static allowlist — ALWAYS query DB (never default to permitted=true)
      try {
        const { getServiceClient: _gsc } = await import("@/lib/supabase");
        const supabase = _gsc();
        const { data: mirrorRows, error: mirrorErr } = await supabase
          .from("devnet_mints")
          .select("devnet_mint")
          .eq("devnet_mint", mintAddress)
          .order("created_at", { ascending: false })
          .limit(1);
        if (mirrorErr) {
          Sentry.captureException(mirrorErr, {
            tags: { endpoint: "/api/devnet-pre-fund", phase: "dynamic-mint-check" },
          });
        }
        const mirrorRow = mirrorRows?.[0];
        // GH#1816: Explicit type guard — verify mirrorRow has required devnet_mint property.
        // Previously !!mirrorRow?.devnet_mint would correctly fail-closed (undefined → false),
        // but being explicit about structure validation is clearer and prevents subtle bugs
        // if the schema changes or malformed data is returned from DB.
        finallyPermitted = !!(
          mirrorRow &&
          typeof mirrorRow === "object" &&
          "devnet_mint" in mirrorRow &&
          typeof (mirrorRow as Record<string, unknown>).devnet_mint === "string"
        );
      } catch (e) {
        Sentry.captureException(e, {
          tags: { endpoint: "/api/devnet-pre-fund", phase: "dynamic-mint-check" },
        });
        // DB unavailable and no static allowlist: check emergency mints list as fallback
        // If no emergency mints are configured, deny by default (fail-closed security)
        finallyPermitted = EMERGENCY_DEVNET_MINTS.has(mintAddress);
        if (!finallyPermitted && EMERGENCY_DEVNET_MINTS.size === 0) {
          Sentry.captureMessage(
            "devnet-pre-fund: DB unavailable, no emergency mints configured, and mint not in emergency allowlist",
            "warning"
          );
        }
      }
    }
    if (!finallyPermitted) {
      return NextResponse.json({ error: "mintAddress not permitted" }, { status: 400 });
    }

    let mintPk: PublicKey;
    let walletPk: PublicKey;
    try {
      mintPk = new PublicKey(mintAddress);
    } catch {
      return NextResponse.json({ error: "Invalid mintAddress" }, { status: 400 });
    }
    try {
      walletPk = new PublicKey(walletAddress);
    } catch {
      return NextResponse.json({ error: "Invalid walletAddress" }, { status: 400 });
    }

    const cfg = getConfig();

    // #873 defense-in-depth: verify RPC endpoint is devnet before any on-chain operation.
    // getRpcEndpoint() returns the actual Helius URL server-side (not the /api/rpc proxy).
    // Mainnet Helius URL contains "mainnet"; devnet contains "devnet".
    // Public devnet RPC (api.devnet.solana.com) and localhost are also allowed.
    try {
      const rpcHostname = new URL(cfg.rpcUrl).hostname;
      const isDevnetRpc =
        rpcHostname.includes("devnet") ||
        rpcHostname === "localhost" ||
        rpcHostname === "127.0.0.1";
      if (!isDevnetRpc) {
        Sentry.captureMessage(
          `devnet-pre-fund called with non-devnet RPC: ${rpcHostname}`,
          { level: "warning", tags: { endpoint: "/api/devnet-pre-fund" } },
        );
        return NextResponse.json({ error: "Only available on devnet" }, { status: 403 });
      }
    } catch {
      // Malformed RPC URL — getConfig() validated it, so this should never happen
    }

    const connection = getServerConnection("confirmed");

    // S3-C5: prove the connection the mint is SENT on is devnet before any read or send.
    if (!(await senderIsDevnet(connection))) {
      Sentry.captureMessage("devnet-pre-fund refused: sender connection is not proven devnet", {
        level: "warning",
        tags: { endpoint: "/api/devnet-pre-fund" },
      });
      return NextResponse.json({ error: "Only available on devnet" }, { status: 403 });
    }

    // H3: read the on-chain balance FIRST — before touching the 1h rate gate.
    // All three devnet-pre-fund calls inside a single wizard launch (vault seed,
    // LP collateral, insurance top-up — see hooks/useCreateMarket.ts) target the
    // SAME shared sim-USDC collateral mint for the SAME wallet, so they all hash to
    // one gate key (`rateKey` below). Checking the gate before the balance meant the
    // 2nd/3rd call in one flow always hit the 1st call's still-open 1h claim and
    // 429'd, throwing mid-launch. The mint tops up to 2× the full
    // three-step requirement, so once the first call funds the wallet the remaining
    // calls in the same flow see a sufficient balance here and return a 200 no-op —
    // the gate is never touched again for the rest of that launch.
    const ata = await getAssociatedTokenAddress(mintPk, walletPk);
    let currentBalance = 0n;
    let ataExists = false;
    try {
      const acct = await getAccount(connection, ata);
      currentBalance = acct.amount;
      ataExists = true;
    } catch {
      // ATA doesn't exist yet
    }

    if (currentBalance >= fullRequirement) {
      return NextResponse.json({
        status: "sufficient",
        balance: currentBalance.toString(),
        required: fullRequirement.toString(),
        message: "Wallet already has sufficient tokens",
      });
    }

    // Per-IP bound on the shared DEVNET_MINT_AUTHORITY_KEYPAIR, mirroring
    // /api/faucet, /api/playground/faucet, /api/auto-fund and /api/devnet-airdrop.
    // This endpoint was the only one of the five without it (GH#2471's vector),
    // and the mint amount is now request-derived, so the per-request ceiling alone
    // is not a sufficient bound. Placed AFTER the sufficient-balance short-circuit
    // so the second in-launch call spends no IP budget, and BEFORE the 1h gate.
    const fundRl = await checkFundRateLimit(getClientIp(req));
    if (!fundRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please slow down and try again shortly." },
        { status: 429, headers: { "Retry-After": String(fundRl.retryAfter) } },
      );
    }

    // Rate limit: DB-backed (Supabase) primary gate, durable Blob-backed fallback
    // (prefund-claim-store.ts) when Supabase is unavailable. Only consumed here —
    // once we know a real mint is about to happen.
    const fundType = `devnet-pre-fund:${mintAddress}`;
    const rateKey = `${walletAddress}:${fundType}`;

    let usingFallbackGate = false;
    let reservedFallbackClaim = false;

    const releaseFallbackClaim = async () => {
      if (reservedFallbackClaim) {
        reservedFallbackClaim = false;
        await releaseClaim(rateKey);
      }
    };

    releaseFallbackClaimOnError = releaseFallbackClaim;
    let supabaseForGate: ReturnType<typeof import("@/lib/supabase").getServiceClient> | null = null;
    let gate: { allowed: boolean; nextClaimAt: string | null; claimId?: number } = { allowed: true, nextClaimAt: null };
    try {
      const sbMod = await import("@/lib/supabase");
      const gateMod = await import("@/lib/faucet-rate-gate");
      supabaseForGate = sbMod.getServiceClient();
      gate = await gateMod.tryFaucetGate(supabaseForGate, walletAddress, fundType, PREFUND_WINDOW_MS);
    } catch {
      usingFallbackGate = true;
      // Read-only pre-check (mirrors the Supabase pre-check SELECT in
      // faucet-rate-gate.ts): does NOT reserve. A cheap early-exit 429 before doing
      // any mint-adjacent work below. The authoritative check-and-reserve happens via
      // reserveClaim() immediately before the mint transaction is built — that's what
      // actually closes the check-before-record race, not this pre-check.
      const { limited, nextClaimAt } = await peekClaim(rateKey);
      gate = { allowed: !limited, nextClaimAt };
    }
    // GH#2597: the Supabase gate is check-AND-reserve, so from here the claim is
    // already spent. Three server-misconfiguration paths below used to `return` a
    // 500 without giving it back, so a deployment problem cost the caller their
    // 1h window and funded nothing — and because they `return` rather than throw,
    // the outer catch that releases the Blob fallback claim never ran either.
    //
    // Armed here, disarmed only once a mint has CONFIRMED, and called from the
    // outer catch as well, so the DEFAULT is "release unless the claim was spent"
    // rather than "leak unless someone remembered". Releasing at each early return
    // was the alternative, and it is the shape that already failed once: #2521
    // fixed this on /api/auto-fund and its own text assumed the siblings were clean.
    //
    // NOTE the disarm is on CONFIRMATION, not on broadcast: sendAndConfirmServerTx
    // throws if it has not seen `confirmed` within 45s while the blockhash stays
    // valid for ~60-90s, so a tx can land after that throw. The release below is
    // therefore still reachable for a mint that ultimately succeeds — except for
    // the confirmation-timeout case, which the mint catch below now treats as an
    // unknown outcome and keeps the claim for (GH#2599).
    //
    // Best-effort by construction: a Supabase hiccup during cleanup must not turn
    // a 500 into a worse one.
    // `gate.claimId != null` is the term doing the work here, NOT `supabaseForGate`:
    // that is assigned BEFORE the throwing tryFaucetGate call, so in fallback mode
    // it is usually non-null. Fallback mode reassigns `gate` from peekClaim, which
    // reserves nothing and carries no claimId, so the closure correctly stays null.
    // Simplifying this condition to `gate.allowed && supabaseForGate` would arm a
    // closure that deletes by `id = undefined`.
    // A reserved claim with NO id is unreleasable, and silent. tryFaucetGate
    // returns `claimId: data?.id`, so an INSERT that commits while `.select()`
    // returns no representation yields allowed:true with claimId undefined — the
    // row exists, the claim is spent, and nothing can give it back. The closure
    // below cannot arm, so every path leaks exactly as it did before this fix.
    // Cannot be repaired from here (there is no handle), so make it visible
    // instead of letting it look like a working release.
    if (gate.allowed && gate.claimId == null && !usingFallbackGate) {
      console.warn(
        "[devnet-pre-fund] faucet claim reserved without an id — it cannot be released if this request fails",
      );
      Sentry.captureMessage("devnet-pre-fund: faucet claim reserved with no claimId", {
        level: "warning",
        tags: { endpoint: "/api/devnet-pre-fund" },
      });
    }

    if (gate.allowed && supabaseForGate && gate.claimId != null) {
      const claimId = gate.claimId;
      const sb = supabaseForGate;
      // Self-disarming, which is what makes calling it from the outer catch safe:
      // at most one delete per request however many exits reach it.
      let outstanding = true;
      releaseGateClaimOnExit = async () => {
        if (!outstanding) return;
        outstanding = false;
        try {
          const { releaseFaucetClaim } = await import("@/lib/faucet-rate-gate");
          // Bounded: supabase-js uses fetch with no default timeout, and the
          // try/catch below catches rejections, not hangs. Without this a Supabase
          // incident turns an instant, actionable 500 into a request that holds the
          // function until the platform kills it — and cases 1 and 2 are
          // deployment-wide, so that would be every caller.
          await withTimeout(releaseFaucetClaim(sb, claimId), 3_000);
        } catch (releaseErr) {
          console.warn("[devnet-pre-fund] failed to release faucet claim:", releaseErr);
        }
      };
    }

    if (!gate.allowed) {
      return NextResponse.json(
        { error: "Already pre-funded recently", nextClaimAt: gate.nextClaimAt },
        { status: 429 },
      );
    }

    // Load mint authority
    const mintAuthKeyJson = process.env.DEVNET_MINT_AUTHORITY_KEYPAIR;
    if (!mintAuthKeyJson) {
      await releaseGateClaimOnExit?.();
      return NextResponse.json(
        { error: "Server not configured for devnet minting (DEVNET_MINT_AUTHORITY_KEYPAIR missing)" },
        { status: 500 },
      );
    }
    let mintAuthority: Keypair;
    try {
      mintAuthority = Keypair.fromSecretKey(
        Uint8Array.from(JSON.parse(mintAuthKeyJson)),
      );
    } catch {
      await releaseGateClaimOnExit?.();
      return NextResponse.json(
        { error: "Server keypair configuration is invalid" },
        { status: 500 },
      );
    }

    // Pre-flight: verify the configured keypair is actually the mint authority
    // This catches env misconfigurations early with a clear error instead of
    // a generic "Internal server error" from a failed mintTo instruction.
    try {
      const mintInfo = await getMint(connection, mintPk);
      if (
        !mintInfo.mintAuthority ||
        !mintInfo.mintAuthority.equals(mintAuthority.publicKey)
      ) {
        const configuredAuth = mintAuthority.publicKey.toBase58().slice(0, 8);
        const onChainAuth = mintInfo.mintAuthority
          ? mintInfo.mintAuthority.toBase58().slice(0, 8)
          : "none";
        Sentry.captureMessage(
          `Mint authority mismatch for ${mintAddress}: configured=${configuredAuth}… on-chain=${onChainAuth}…`,
          { level: "error", tags: { endpoint: "/api/devnet-pre-fund" } },
        );
        await releaseGateClaimOnExit?.();
        return NextResponse.json(
          {
            error: "Mint authority mismatch — server keypair is not the authority for this mint. Contact team.",
            detail: `configured=${configuredAuth}… on-chain=${onChainAuth}…`,
          },
          { status: 500 },
        );
      }
    } catch (e) {
      // If we can't fetch mint info, proceed and let the tx fail naturally
      Sentry.captureException(e, {
        tags: { endpoint: "/api/devnet-pre-fund", phase: "authority-check" },
      });
    }

    // Need to fund: top up to 2× the requirement for THIS launch. Because the
    // requirement now includes both backing seeds, one mint covers the whole
    // launch and the later calls short-circuit at the balance check above
    // instead of reaching the 1h gate.
    const toMint = fundAmountFor(fullRequirement) - currentBalance;

    // Reserve the durable fallback claim immediately before mint work.
    // reserveClaim() atomically-enough (see prefund-claim-store.ts) re-checks AND
    // records in one Blob read-modify-write, closing the check-before-record race
    // across concurrent requests/instances in degraded/fallback mode.
    if (usingFallbackGate) {
      const { reserved, nextClaimAt } = await reserveClaim(rateKey, PREFUND_CLAIM_TTL_MS);

      if (!reserved) {
        return NextResponse.json(
          { error: "Already pre-funded recently", nextClaimAt },
          { status: 429 },
        );
      }

      reservedFallbackClaim = true;
    }

    const tx = new Transaction();

    // Create ATA if it doesn't exist
    if (!ataExists) {
      tx.add(
        createAssociatedTokenAccountInstruction(
          mintAuthority.publicKey, // payer
          ata,
          walletPk,
          mintPk,
        ),
      );
    }

    // Mint tokens to ATA
    tx.add(
      createMintToInstruction(
        mintPk,
        ata,
        mintAuthority.publicKey,
        toMint,
      ),
    );

    let sig: string;
    try {
      // Robust send+confirm: the padre load-balanced RPC throws BlockhashNotFound /
      // "block height exceeded" even when the mint lands, which surfaced here as a
      // 500 on the create-market pre-fund / sim-USDC-claim step.
      sig = await sendAndConfirmServerTx(connection, tx, [mintAuthority], { timeoutMs: 45_000 });
    } catch (txErr) {
      // Broadcast, but no status within the timeout: NOT proof the mint failed —
      // the blockhash outlives the 45s wait, so it can still land. Giving the
      // claim back here would let an immediate retry mint a second time. Keep
      // both claims (disarm the releases) and tell the caller not to retry; this
      // mirrors the playground faucet's unresolved-outcome handling (#2602).
      if (txErr instanceof ServerSignatureTimeoutError) {
        releaseGateClaimOnExit = null;
        reservedFallbackClaim = false;
        Sentry.captureException(txErr, {
          tags: { endpoint: "/api/devnet-pre-fund", step: "mint", outcome: "unknown" },
          extra: { signature: txErr.signature },
        });
        return NextResponse.json(
          {
            error:
              "Sim-USDC mint was broadcast but not yet confirmed. It may still arrive — " +
              "check your balance before retrying.",
            pending: true,
            retryable: false,
            signature: txErr.signature,
          },
          { status: 503 },
        );
      }

      // TX failed — release DB gate if available.
      if (releaseGateClaimOnExit) {
        try {
          await releaseGateClaimOnExit();
        } catch {
          /* best-effort */
        }
      }

      // TX failed after reserving the durable fallback claim.
      // Release it so a failed mint does not lock the wallet/mint pair for 1h.
      await releaseFallbackClaim();

      throw txErr;
    }

    // Mint confirmed. If we reserved a fallback claim, COMMIT it now by clearing the
    // "reserved" flag — this is the fix for the release-after-success edge case: the
    // outer catch below calls releaseFallbackClaimOnError() on ANY thrown error, but
    // until this line the reserved flag stayed true even after a successful mint. A
    // throw between a confirmed mint (e.g. response serialization) and the `return`
    // would otherwise wrongly release a real mint's claim, letting the wallet
    // immediately re-claim and over-mint. Flipping the flag off here makes
    // releaseFallbackClaim() (and the outer-catch call to it) a no-op from this point
    // on — the claim stays recorded in the durable store for its full TTL, which is
    // exactly what a genuine successful mint should do. Nothing further to write:
    // reserveClaim() above already durably persisted the claim.
    reservedFallbackClaim = false;
    // GH#2597: the claim was SPENT on a mint that CONFIRMED, so it must not be
    // given back. Without this, a throw anywhere after here — building the
    // response, or any code added later — would reach the outer catch and release
    // a claim that was legitimately used, handing back a 1h window that had been
    // consumed. That is a rate-limit bypass, i.e. worse than the leak this change
    // fixes, so it is the one disarm that has to exist.
    releaseGateClaimOnExit = null;

    return NextResponse.json({
      status: "funded",
      minted: toMint.toString(),
      newBalance: (currentBalance + toMint).toString(),
      signature: sig,
    });
  } catch (error) {
    try {
      await releaseFallbackClaimOnError?.();
    } catch {
      /* best-effort */
    }
    // GH#2597: any throw between arming and a landed mint also gives the claim
    // back. Self-disarming, so this is a no-op when an early return already did.
    try {
      await releaseGateClaimOnExit?.();
    } catch {
      /* best-effort */
    }

    Sentry.captureException(error, {
      tags: { endpoint: "/api/devnet-pre-fund", method: "POST" },
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
