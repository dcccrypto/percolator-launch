import { describe, it, expect, vi } from "vitest";
import { readTokenBalance } from "@/hooks/lean/useLeanEngine";
import type { Connection, PublicKey } from "@solana/web3.js";

describe("F8 wallet balance read", () => {
  const conn = (e: unknown) => ({ getTokenAccountBalance: async () => { throw e; } }) as unknown as Connection;
  const ata = {} as PublicKey;
  it("maps a missing token account to 0", async () => {
    expect(await readTokenBalance(conn(new Error("failed to get token account balance: Invalid param: could not find account")), ata)).toBe(0n);
  });
  it("does not turn other errors into 0", async () => {
    await expect(readTokenBalance(conn(new Error("429 Too Many Requests")), ata)).rejects.toThrow("429");
  });
  it("returns the amount", async () => {
    const c = { getTokenAccountBalance: async () => ({ value: { amount: "5000000" } }) } as unknown as Connection;
    expect(await readTokenBalance(c, ata)).toBe(5000000n);
  });
});
