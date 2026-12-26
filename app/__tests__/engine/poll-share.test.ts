// @vitest-environment node
/** dedupeConnection / sharedRead / invalidateReads (lib/engine/poll.ts): identical reads are one request, failures are not remembered, a send or refresh forces a fresh read. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair } from "@solana/web3.js";
vi.mock("@/lib/tx", () => ({ sendTx: async () => "sig" }));
import { sendPlan } from "@/lib/engine/send";
import { dedupeConnection, sharedRead, invalidateReads, LEAN_ONCE_OPTS } from "@/lib/engine/poll";

const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey;
beforeEach(() => { vi.useFakeTimers(); invalidateReads(); });
afterEach(() => vi.useRealTimers());

const fake = () => { const n: Record<string, number> = {}; const f = (m: string, v: unknown) => async (..._a: unknown[]) => { n[m] = (n[m] ?? 0) + 1; return v; };
  return { n, c: { getSlot: f("getSlot", 7), getAccountInfo: f("getAccountInfo", null), sendRawTransaction: f("send", "sig") } as never as { getSlot(): Promise<number>; getAccountInfo(k: unknown, c?: string): Promise<unknown>; sendRawTransaction(): Promise<string> } }; };

describe("dedupeConnection", () => {
  it("the same read within 2 s (or in flight) is one request; another key or a later time is another", async () => {
    const { n, c } = fake(); const d = dedupeConnection(c);
    await Promise.all([d.getSlot(), d.getSlot(), d.getAccountInfo(A, "confirmed"), d.getAccountInfo(A, "confirmed"), d.getAccountInfo(B, "confirmed")]);
    expect(n).toEqual({ getSlot: 1, getAccountInfo: 2 });
    await vi.advanceTimersByTimeAsync(1_000); await d.getSlot(); expect(n.getSlot).toBe(1);
    await vi.advanceTimersByTimeAsync(1_500); await d.getSlot(); expect(n.getSlot).toBe(2);
  });
  it("invalidateReads forces a fresh read; writes are never shared", async () => {
    const { n, c } = fake(); const d = dedupeConnection(c);
    await d.getSlot(); invalidateReads(); await d.getSlot(); expect(n.getSlot).toBe(2);
    await d.sendRawTransaction(); await d.sendRawTransaction(); expect(n.send).toBe(2);
  });
  it("a failed read is not remembered", async () => {
    let k = 0; const d = dedupeConnection({ getSlot: async () => { if (k++ === 0) throw new Error("429"); return 5; } });
    await expect(d.getSlot()).rejects.toThrow("429"); expect(await d.getSlot()).toBe(5);
  });
});

describe("sharedRead", () => {
  it("serves one scan for its TTL to every caller, then reads again; failures and `keep=false` results are not kept", async () => {
    let n = 0; const scan = async () => ++n;
    expect(await Promise.all([sharedRead("k1", 60_000, scan), sharedRead("k1", 60_000, scan)])).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(59_000); expect(await sharedRead("k1", 60_000, scan)).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000); expect(await sharedRead("k1", 60_000, scan)).toBe(2);
    invalidateReads(); expect(await sharedRead("k1", 60_000, scan)).toBe(3);
    await expect(sharedRead("k2", 60_000, async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await sharedRead("k2", 60_000, scan)).toBe(4);
    await sharedRead("k3", 60_000, scan, () => false); expect(await sharedRead("k3", 60_000, scan)).toBe(6);
  });
});

describe("refresh right after a send", () => {
  it("sendPlan drops every shared read, so the poll that follows a send reads the chain again", async () => {
    const { n, c } = fake(); const d = dedupeConnection(c); let scans = 0;
    await d.getSlot(); await sharedRead("scan", 60_000, async () => ++scans);
    await sendPlan({ connection: d as never, wallet: {} as never, plan: { label: "x", instructions: [], signers: [] } as never });
    await d.getSlot(); await sharedRead("scan", 60_000, async () => ++scans);
    expect([n.getSlot, scans]).toEqual([2, 2]);
  });
});

describe("one-shot reads (feeds, launch environment)", () => {
  it("are tried again every 30 s while they have no data, never once they have some (a rate-limited RPC must not leave the launch form stuck until a reload)", () => {
    expect(LEAN_ONCE_OPTS.refreshInterval(undefined)).toBe(30_000);
    expect(LEAN_ONCE_OPTS.refreshInterval([])).toBe(0);
    expect(LEAN_ONCE_OPTS.refreshWhenHidden).toBe(false);
  });
});

describe("invalidateDeduped", () => {
  it("the next read of an account goes to the chain; a scan shared for a minute stays", async () => {
    const { dedupeConnection: dedupe, invalidateDeduped, sharedRead: share } = await import("@/lib/engine/poll");
    let reads = 0, scans = 0; const c = dedupe({ getAccountInfo: async (_k: string) => ++reads }), scan = () => share("t:inv-dedupe", 60_000, async () => ++scans);
    await c.getAccountInfo("a"); await c.getAccountInfo("a"); await scan(); expect([reads, scans]).toEqual([1, 1]);
    invalidateDeduped(); await c.getAccountInfo("a"); await scan(); expect([reads, scans]).toEqual([2, 1]);
  });
});
