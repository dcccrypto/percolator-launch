// @vitest-environment node
/** F1: an empty account batch is not a request; one cycle reads an account once; the all-markets limits panel polls every 30 s. */
import { describe, it, expect, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { dedupeConnection } from "@/lib/engine/poll";
import { cycleConnection } from "@/lib/engine/addons/views/batch";
import { MARKET_LIMITS_POLL_MS } from "@/hooks/lean/addons/useMarketLimits";

const k = () => Keypair.generate().publicKey;

describe("rpc load guards", () => {
  it("getMultipleAccountsInfo([]) makes no request; a non-empty batch still does", async () => {
    const net = vi.fn(async (ks: unknown[]) => ks.map(() => null));
    const conn = dedupeConnection({ getMultipleAccountsInfo: net } as never) as unknown as { getMultipleAccountsInfo: (ks: unknown[]) => Promise<unknown[]> };
    expect(await conn.getMultipleAccountsInfo([])).toEqual([]);
    expect(net).not.toHaveBeenCalled();
    expect(await conn.getMultipleAccountsInfo([k()])).toEqual([null]);
    expect(net).toHaveBeenCalledTimes(1);
  });
  it("a cycle connection reads the same account once, found or missing", async () => {
    const reg = k(), gone = k();
    const net = vi.fn(async (key: { equals: (o: unknown) => boolean }) => (key.equals(reg) ? { data: Buffer.alloc(1), owner: reg, lamports: 1, executable: false } : null));
    const cyc = cycleConnection({ getAccountInfo: net } as never);
    for (let i = 0; i < 5; i++) { await cyc.getAccountInfo(reg); await cyc.getAccountInfo(gone); }
    expect(net).toHaveBeenCalledTimes(2);
  });
  it("the limits panel for all markets polls every 30 s", () => { expect(MARKET_LIMITS_POLL_MS).toBe(30_000); });
});

describe("a failed prefetch batch", () => {
  it("is retried once, and a second failure is thrown instead of falling back to one read per account", async () => {
    const keys = [k(), k(), k()];
    let n = 0;
    const net = vi.fn(async (ks: unknown[]) => { n++; if (n === 1) throw new Error("failed to get info for accounts"); return ks.map(() => null); });
    const single = vi.fn(async () => null);
    const cyc = cycleConnection({ getMultipleAccountsInfo: net, getAccountInfo: single } as never);
    await cyc.prefetch(keys);
    expect(net).toHaveBeenCalledTimes(2);
    await cyc.getAccountInfo(keys[0]); expect(single).not.toHaveBeenCalled(); // known from the retried batch
    const bad = cycleConnection({ getMultipleAccountsInfo: vi.fn(async () => { throw new Error("429"); }), getAccountInfo: single } as never);
    await expect(bad.prefetch([k()])).rejects.toThrow("429");
    expect(single).not.toHaveBeenCalled();
  });
});
