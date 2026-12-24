import { describe, it, expect, afterEach, vi } from "vitest";
import { getEngineKind, isLeanEngine, __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { RustLegacyAdapter } from "@/lib/engine/rust";
import { EngineUnsupportedError } from "@/lib/engine/types";
import { Connection, PublicKey } from "@solana/web3.js";

afterEach(() => { __setEngineForTest(null); vi.unstubAllEnvs(); });

describe("engine switch (rollback = rust by default)", () => {
  it("unset, empty and unknown values mean rust", () => {
    for (const v of [undefined, "", "rust", "RUST", "banana", "lean2"]) {
      vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", v as string);
      expect(getEngineKind()).toBe("rust");
      expect(isLeanEngine()).toBe(false);
    }
  });
  it("only `lean` (any case, trimmed) selects the Lean engine", () => {
    for (const v of ["lean", "LEAN", " lean "]) { vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", v); expect(getEngineKind()).toBe("lean"); }
  });
  it("on the rust engine the loader returns the legacy adapter WITHOUT loading the Lean package", async () => {
    __setEngineForTest("rust");
    const a = await createEngineAdapter(new Connection("http://127.0.0.1:1"));
    expect(a).toBeInstanceOf(RustLegacyAdapter);
    expect(a.kind).toBe("rust");
    expect(a.capabilities).toMatchObject({ legacyHooks: true, trade: false, depositWithdraw: false, lpVault: false });
  });
  it("every flow on the legacy adapter fails loudly instead of silently doing nothing", () => {
    const a = new RustLegacyAdapter(), k = PublicKey.default;
    expect(() => a.getMarkets()).toThrow(EngineUnsupportedError);
    expect(() => a.planDeposit({ owner: k, account: k, sourceToken: k, amount: 1n })).toThrow(/rust engine runs through the legacy slab hooks/);
    expect(() => a.planOpen({ owner: k, account: k, marketId: "x", side: "long", size: 1n })).toThrow(EngineUnsupportedError);
    expect(a.isTransientError()).toBe(false);
  });
  it("lean selected without any deployment configured is a clear error, not a crash", async () => {
    __setEngineForTest("lean");
    await expect(createEngineAdapter(new Connection("http://127.0.0.1:1"))).rejects.toThrow(/no deployment is configured/);
  });
});
