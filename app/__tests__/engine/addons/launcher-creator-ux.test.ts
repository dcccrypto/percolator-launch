import { describe, it, expect, vi } from "vitest";
import { EngineRefusal } from "@/lib/engine/send";
import { retryOnStaleFeed } from "@/lib/engine/addons/launcher/flows";
import { feedHealth, formatAge, freshestFeedSymbol, pythPublishTimeSecs } from "@/lib/engine/addons/launcher/plans";
import { readTokenBalance } from "@/hooks/lean/useLeanEngine";
import type { Connection, PublicKey } from "@solana/web3.js";

const stale = () => new EngineRefusal(300, "FeedRelay refused: adapter.feedStale (300)", "2/2 activate");
const base = () => ({ sleep: vi.fn(async () => {}), cancelled: () => false });

describe("F4 retry on a stale feed", () => {
  it("retries a 300 refusal until it lands, reporting the attempt", async () => {
    const waits: unknown[] = [];
    let n = 0;
    const r = await retryOnStaleFeed(async () => { if (++n < 3) throw stale(); return "ok"; }, undefined, { ...base(), onWait: (w) => waits.push(w) });
    expect(r).toBe("ok"); expect(n).toBe(3);
    // "waiting" shows for each refused attempt and is cleared while the retry itself runs (simulation / wallet prompt)
    expect(waits.map((w) => (w ? (w as { attempt: number }).attempt : null))).toEqual([1, null, 2, null, null]);
  });
  it("passes the session of the failed run to the retry", async () => {
    const session = { done: [true] } as never;
    const seen: unknown[] = [];
    await retryOnStaleFeed(async (s) => { seen.push(s); if (seen.length === 1) throw Object.assign(stale(), { session }); return 1; }, undefined, base());
    expect(seen).toEqual([undefined, session]);
  });
  it("does not retry other errors", async () => {
    let n = 0;
    await expect(retryOnStaleFeed(async () => { n++; throw new Error("boom"); }, undefined, base())).rejects.toThrow("boom");
    expect(n).toBe(1);
  });
  it("stops at the bound", async () => {
    let t = 0, n = 0;
    await expect(retryOnStaleFeed(async () => { n++; throw stale(); }, undefined, { sleep: async (ms) => { t += ms; }, cancelled: () => false, now: () => t, intervalMs: 5000, maxMs: 20000 })).rejects.toBeInstanceOf(EngineRefusal);
    expect(n).toBe(5);
  });
  it("stops when cancelled", async () => {
    let c = false, n = 0;
    await expect(retryOnStaleFeed(async () => { n++; throw stale(); }, undefined, { sleep: async () => { c = true; }, cancelled: () => c })).rejects.toBeInstanceOf(EngineRefusal);
    expect(n).toBe(1);
  });
});

describe("F3 feed age", () => {
  it("classifies fresh / behind / stale / unknown", () => {
    expect(feedHealth(1000 - 10, 1000)).toEqual({ health: "fresh", ageSecs: 10 });
    expect(feedHealth(1000 - 120, 1000).health).toBe("behind");
    expect(feedHealth(1000 - 3600, 1000).health).toBe("stale");
    expect(feedHealth(null, 1000)).toEqual({ health: "unknown", ageSecs: null });
  });
  it("formats ages", () => {
    expect(formatAge(42)).toBe("42 s"); expect(formatAge(420)).toBe("7 min"); expect(formatAge(3 * 3600)).toBe("3 h"); expect(formatAge(3 * 86400)).toBe("3 d");
  });
  it("defaults to the freshest feed and skips stale ones", () => {
    const feeds = [{ symbol: "SOL" }, { symbol: "BTC" }, { symbol: "ETH" }];
    expect(freshestFeedSymbol(feeds, { SOL: 990, BTC: 995, ETH: 900 }, 1000)).toBe("BTC");
    expect(freshestFeedSymbol(feeds, { SOL: 1000 - 5000, BTC: 990, ETH: 1000 - 5000 }, 1000)).toBe("BTC");
    expect(freshestFeedSymbol(feeds, undefined, 1000)).toBe("SOL");
  });
  it("reads publish time of a Full PriceUpdateV2", () => {
    const b = Buffer.alloc(134); b[40] = 1; b.writeBigInt64LE(1234n, 93);
    expect(pythPublishTimeSecs(b)).toBe(1234);
    b[40] = 0; expect(pythPublishTimeSecs(b)).toBeNull();
  });
});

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
