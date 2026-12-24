// @vitest-environment happy-dom
/** useEarnRunner refuses a second concurrent press (the `inflight` guard). */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: W, signTransaction: async (t: never) => t }) }));
const W = Keypair.generate().publicKey;
import { useEarnRunner } from "@/hooks/lean/addons/useEarnRunner";

const ctx = {} as never;
describe("useEarnRunner", () => {
  it("a finished action shows '<name>: done'", async () => {
    const { result } = renderHook(() => useEarnRunner(ctx, async () => {}));
    await act(async () => { await result.current.run("mint", async () => ({})); });
    expect(result.current.status).toBe("mint: done");
  });
  it("two concurrent presses run the action once", async () => {
    const { result } = renderHook(() => useEarnRunner(ctx, async () => {}));
    let release!: () => void, calls = 0;
    const gate = new Promise<void>((r) => { release = r; });
    const fn = async () => { calls++; await gate; };
    let p1!: Promise<unknown>, p2!: Promise<unknown>;
    await act(async () => { p1 = result.current.run("mint", fn); p2 = result.current.run("mint", fn); release(); await Promise.all([p1, p2]); });
    expect(calls).toBe(1);
  });
});
