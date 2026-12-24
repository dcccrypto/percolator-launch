/** Council ux1209-4038 r1 #5: a failed price-feed lookup is "couldn't check", never "this pool can't be priced". */
import { describe, it, expect } from "vitest";
import { deriveTokenPoolStatus, notRegistrableReasonFor, ORACLE_CHECK_FAILED_COPY } from "@/lib/create-pool-status";
import { UNSUPPORTED_POOL_COPY } from "@/lib/wizard-copy";

describe("create pool status", () => {
  it("lookup failed (503/timeout) -> error state with the couldn't-check copy, in step 1 and at the launch gate", () => {
    expect(deriveTokenPoolStatus({ oracleResolving: false, registrable: false, oracleResolveFailed: true, error: null })).toEqual({ state: "error", reason: ORACLE_CHECK_FAILED_COPY });
    expect(notRegistrableReasonFor({ registrable: false, oracleResolveFailed: true, error: null })).toBe(ORACLE_CHECK_FAILED_COPY);
    expect(ORACLE_CHECK_FAILED_COPY).not.toMatch(/can't price|can't be priced/);
  });
  it("lookup answered 'no supported pool' -> none + the unsupported copy", () => {
    expect(deriveTokenPoolStatus({ oracleResolving: false, registrable: false, oracleResolveFailed: false, error: null })).toEqual({ state: "none", reason: UNSUPPORTED_POOL_COPY });
  });
  it("checking / found", () => {
    expect(deriveTokenPoolStatus({ oracleResolving: true, registrable: false, oracleResolveFailed: false }).state).toBe("checking");
    expect(deriveTokenPoolStatus({ oracleResolving: false, registrable: true, oracleResolveFailed: false }).state).toBe("found");
    expect(notRegistrableReasonFor({ registrable: true, oracleResolveFailed: true })).toBeNull();
  });
});
