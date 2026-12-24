/** Council r2 #7: the SOL airdrop client timeout keeps its specific copy (the airdrop may still land), not the generic failure. */
import { describe, expect, it } from "vitest";
import { FAUCET_TIMEOUT_COPY, solAirdropFailureCopy } from "@/lib/devnet-faucet-ux";
import { FAUCET_TIMEOUT_COPY as FROM_HOOK } from "@/hooks/useDevnetFaucet";

describe("solAirdropFailureCopy timeout", () => {
  it("timeout error -> pending kind with the timeout copy, not 'couldn't get devnet SOL'", () => {
    const m = solAirdropFailureCopy(new Error(FAUCET_TIMEOUT_COPY));
    expect(m.kind).toBe("pending");
    expect(m.message).toBe(FAUCET_TIMEOUT_COPY);
    expect(m.message).not.toMatch(/couldn't get devnet SOL/);
    expect(FROM_HOOK).toBe(FAUCET_TIMEOUT_COPY);
  });
  it("'SOL airdrop not confirmed' (60 s wait ran out) is pending too", () => {
    expect(solAirdropFailureCopy(new Error("SOL airdrop not confirmed")).kind).toBe("pending");
  });
  it("other failures stay generic", () => {
    expect(solAirdropFailureCopy(new Error("boom")).kind).toBe("failed");
  });
});
