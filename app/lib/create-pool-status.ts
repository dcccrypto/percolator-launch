/**
 * ux-1209 F3 + council ux1209-4038 r1 #5: what step 1 of the create wizard says about the token's price feed.
 * A lookup that FAILED (503 / timeout: useQuickLaunch oracleResolveFailed) is "couldn't check", never "can't be priced".
 */
import { UNSUPPORTED_POOL_COPY } from "@/lib/wizard-copy";

export const ORACLE_CHECK_FAILED_COPY =
  "We couldn't check this token's price feed just now (the lookup failed), so we can't tell yet whether it can launch. Press Retry, or clear the address and paste it again.";

export type TokenPoolStatus = { state: "checking" | "found" | "none" | "error"; reason?: string | null };

export function deriveTokenPoolStatus(q: { oracleResolving: boolean; registrable: boolean; oracleResolveFailed: boolean; error?: string | null }): TokenPoolStatus {
  if (q.oracleResolving) return { state: "checking" };
  if (q.registrable) return { state: "found" };
  if (q.oracleResolveFailed) return { state: "error", reason: ORACLE_CHECK_FAILED_COPY };
  return { state: "none", reason: q.error ?? UNSUPPORTED_POOL_COPY };
}

/** The launch-gate reason for an unregistrable token, with the same "couldn't check" distinction. */
export function notRegistrableReasonFor(q: { registrable: boolean; oracleResolveFailed: boolean; error?: string | null }): string | null {
  if (q.registrable) return null;
  return q.oracleResolveFailed ? ORACLE_CHECK_FAILED_COPY : (q.error ?? UNSUPPORTED_POOL_COPY);
}
