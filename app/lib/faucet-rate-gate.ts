/**
 * GH#1595: INSERT-as-gate rate limiter for faucet + auto-fund.
 *
 * Uses the `faucet_claims` table with UNIQUE(wallet, fund_type).
 * Concurrent requests race on INSERT — exactly one wins, others get 23505.
 * Eliminates the SELECT→INSERT TOCTOU window.
 *
 * GH#1803: Pre-check SELECT added before INSERT to catch rate-limited wallets
 * immediately, before any INSERT attempt or RPC call. Prevents fail-open on
 * transient DB errors (cold connection, etc.) from allowing rate-limited wallets
 * to reach the RPC path and receive a confusing "devnet unavailable" error.
 *
 * Airdrop routes (`/api/airdrop`, `/api/devnet-airdrop`) use the same pre-check +
 * INSERT-as-gate shape.
 */

const RATE_LIMIT_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface GateResult {
  allowed: boolean;
  nextClaimAt: string | null;
  claimId?: number;
}

/**
 * Attempt to claim a faucet rate-limit slot.
 *
 * @param supabase  Service-role Supabase client
 * @param wallet    Wallet address
 * @param fundType  "sol" | "usdc" | "auto-fund" | "playground-faucet"
 * @param windowMs  Rate-limit window (defaults to 24h; the playground faucet
 *                  passes a shorter 1h window while keeping the durable gate).
 */
/**
 * Thrown when the gate cannot function at all (its table is missing), as opposed
 * to a claim being denied. Callers catch this and fall back to their durable
 * claim store — a real gate, not an open door.
 */
export class FaucetGateUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FaucetGateUnavailableError";
  }
}

/**
 * Thrown by the read-only `peekFaucetGate` when the table EXISTS but the read failed (a Supabase blip, a permissions error). Unlike
 * FaucetGateUnavailableError there is no durable store to ask: the status is unknown, and the caller must say so, not guess "available".
 */
export class FaucetGateReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FaucetGateReadError";
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function tryFaucetGate(supabase: any, wallet: string, fundType: string, windowMs: number = RATE_LIMIT_MS): Promise<GateResult> {
  const windowStart = new Date(Date.now() - windowMs).toISOString();

  try {
    // GH#1803: Step 0 — Pre-check SELECT FIRST.
    // Catches rate-limited wallets BEFORE any INSERT or RPC call attempt.
    // This is the canonical rate-limit check: if an active claim exists in the
    // window, return denied immediately without touching the INSERT path.
    // Prevents fail-open on INSERT errors (e.g., cold DB connection on first call)
    // from allowing rate-limited wallets to reach the RPC airdrop path.
    //
    // Note: this does NOT re-introduce the TOCTOU race fixed by GH#1595.
    // The race applies to concurrent FIRST-time requests (two requests both see
    // no row and race to INSERT). For already-rate-limited wallets (active claim
    // already exists), the SELECT reliably returns the row without any race.
    const { data: activeClaim, error: preCheckError } = await supabase
      .from("faucet_claims")
      .select("claimed_at")
      .eq("wallet", wallet)
      .eq("fund_type", fundType)
      .gte("claimed_at", windowStart)
      .maybeSingle();

    if (preCheckError) {
      // A SCHEMA error is not a rate-limit answer — it means this gate cannot
      // function at all, and the caller has a durable fallback gate for exactly
      // that case. Returning `allowed: false` here (rather than throwing) is
      // what let a missing `faucet_claims` table answer "Already pre-funded
      // recently" to every caller, including a wallet's first ever request —
      // silently breaking market creation at the deposit step for everyone,
      // because the caller's catch (which engages the Blob fallback) never ran.
      //
      // PGRST205 = table not in the schema cache; 42P01 = undefined_table.
      // Throw so the caller falls back to a REAL gate instead of a permanent no.
      // Fail-closed is still correct for anything else: a transient DB blip must
      // not open the faucet.
      const code = (preCheckError as { code?: string }).code;
      if (code === "PGRST205" || code === "42P01") {
        throw new FaucetGateUnavailableError(
          `faucet_claims is unavailable (${code}: ${preCheckError.message}) — ` +
            "falling back to the durable claim store. Apply the migration that creates it.",
        );
      }
      console.warn(`[faucet-gate] pre-check SELECT error: ${preCheckError.message}`);
      return { allowed: false, nextClaimAt: null };
    }

    if (activeClaim) {
      const nextClaimAt = new Date(
        new Date(activeClaim.claimed_at as string).getTime() + windowMs,
      ).toISOString();
      return { allowed: false, nextClaimAt };
    }

    // Step 1: Clear expired claim so unique slot is free for re-claim.
    await supabase
      .from("faucet_claims")
      .delete()
      .eq("wallet", wallet)
      .eq("fund_type", fundType)
      .lt("claimed_at", windowStart);

    // Step 2: INSERT-as-gate — race winner records the claim; all others hit 23505.
    const { data, error } = await supabase
      .from("faucet_claims")
      .insert({ wallet, fund_type: fundType, claimed_at: new Date().toISOString() })
      .select("id, claimed_at")
      .maybeSingle();

    if (error) {
      if (error.code === "23505") {
        // Concurrent request won the INSERT race — compute nextClaimAt from existing row.
        const { data: existing } = await supabase
          .from("faucet_claims")
          .select("claimed_at")
          .eq("wallet", wallet)
          .eq("fund_type", fundType)
          .maybeSingle();

        const nextClaimAt = existing
          ? new Date(new Date(existing.claimed_at as string).getTime() + windowMs).toISOString()
          : null;
        return { allowed: false, nextClaimAt };
      }

      // Unexpected DB error — fail closed
      console.warn(`[faucet-gate] INSERT error (code=${error.code}): ${error.message}`);
      return { allowed: false, nextClaimAt: null };
    }

    return { allowed: true, nextClaimAt: null, claimId: (data as { id: number } | null)?.id };
  } catch (err) {
    // "The gate is unavailable" is not "the claim is denied". Swallowing it here
    // is what turned a missing table into a permanent no for every caller, with
    // the durable fallback never reached. Let it out.
    if (err instanceof FaucetGateUnavailableError) throw err;
    console.warn("[faucet-gate] threw:", err instanceof Error ? err.message : String(err));
    return { allowed: false, nextClaimAt: null };
  }
}

/**
 * Read-only: is there an unexpired claim for (wallet, fundType)? Reserves nothing and deletes nothing, so a status
 * check can never spend the caller's claim. Throws FaucetGateUnavailableError when the table is missing (the caller uses its durable store) and
 * FaucetGateReadError on any other read error (the caller says "unknown").
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function peekFaucetGate(supabase: any, wallet: string, fundType: string, windowMs: number = RATE_LIMIT_MS): Promise<{ limited: boolean; nextClaimAt: string | null }> {
  const windowStart = new Date(Date.now() - windowMs).toISOString();
  const { data, error } = await supabase
    .from("faucet_claims")
    .select("claimed_at")
    .eq("wallet", wallet)
    .eq("fund_type", fundType)
    .gte("claimed_at", windowStart)
    .maybeSingle();
  if (error) {
    // The same split tryFaucetGate makes: a SCHEMA error means the gate cannot function (the caller has a durable fallback for that); any other
    // error is a failed read, and tryFaucetGate refuses the top-up on it. So the status is unknown here, never "available".
    const code = (error as { code?: string }).code;
    if (code === "PGRST205" || code === "42P01") throw new FaucetGateUnavailableError(`faucet_claims is unavailable (${code})`);
    throw new FaucetGateReadError(`faucet_claims could not be read (${code ?? "error"})`);
  }
  if (!data) return { limited: false, nextClaimAt: null };
  return { limited: true, nextClaimAt: new Date(new Date(data.claimed_at as string).getTime() + windowMs).toISOString() };
}

/**
 * Release a faucet claim slot (on mint failure so user isn't locked out).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function releaseFaucetClaim(supabase: any, claimId: number): Promise<void> {
  const { error } = await supabase.from("faucet_claims").delete().eq("id", claimId);
  if (error) {
    console.warn(`[faucet-gate] release failed (id=${claimId}): ${error.message}`);
  }
}

/**
 * RC21-1: store the mint signature of a pending (202) claim on its row, so the check-again GET can release exactly this claim on any
 * instance. Needs the nullable `signature` column (migration 20261211000000); returns false when the write fails or the column is
 * missing, and the claim then simply stays held (no release without a stored signature).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function recordFaucetClaimSignature(supabase: any, claimId: number, signature: string): Promise<boolean> {
  const { error } = await supabase.from("faucet_claims").update({ signature }).eq("id", claimId);
  if (error) {
    console.warn(`[faucet-gate] could not store signature (id=${claimId}): ${error.message}`);
    return false;
  }
  return true;
}

/**
 * RC21-1: strict release for the check-again path, keyed by the mint signature stored on the row (or by id for the in-request paths).
 * Returns true only when a gate row was actually deleted; a Supabase error (including a missing `signature` column) is thrown, not
 * swallowed, so the caller can say the claim is still held.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function releaseFaucetClaimStrict(supabase: any, where: { id: number } | { signature: string }): Promise<boolean> {
  let q = supabase.from("faucet_claims").delete();
  if ("id" in where) q = q.eq("id", where.id);
  else q = q.eq("signature", where.signature);
  const { data, error } = await q.select("id");
  if (error) throw new Error(`faucet_claims release failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}
