/** the one step between a connected wallet and a first trade: which one is said, and when nothing is said */
import { describe, expect, it } from "vitest";
import { LOW_SOL, onboardStep } from "@/components/lean/app/start/Onboard";

const base = { wallet: true, usdc: 5_000_000_000n, lamports: LOW_SOL, faucet: true };
describe("first visit: the next step", () => {
  it("says nothing without a wallet, while the balance is not known, and when all is there", () => {
    expect(onboardStep({ ...base, wallet: false })).toBeNull();
    expect(onboardStep({ ...base, usdc: undefined })).toBeNull();
    expect(onboardStep({ ...base, usdc: null })).toBeNull(); // unknown is not zero
    expect(onboardStep(base)).toBeNull();
    expect(onboardStep({ ...base, lamports: undefined })).toBeNull();
  });
  it("offers test money to an empty wallet, and only while the faucet is on", () => {
    expect(onboardStep({ ...base, usdc: 0n, lamports: 0 })).toBe("money");
    expect(onboardStep({ ...base, usdc: 0n, faucet: false })).toBeNull();
  });
  it("says where SOL comes from: the faucet only if it would give this wallet anything", () => {
    expect(onboardStep({ ...base, usdc: 100_000_000n, lamports: 0 })).toBe("fees");
    expect(onboardStep({ ...base, lamports: 0 })).toBe("fees-elsewhere"); // the faucet refuses a wallet that holds half a grant
    expect(onboardStep({ ...base, lamports: 0, faucet: false })).toBe("fees-elsewhere");
  });
});
