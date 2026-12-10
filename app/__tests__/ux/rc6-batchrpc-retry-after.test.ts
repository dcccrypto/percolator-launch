/**
 * RC6 #3: the 429 backoff honours Retry-After (seconds or an HTTP date), never turns an unreadable
 * header into NaN (an instant retry), and keeps the NEXT batch back for as long as the server asked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBatchRpc, parseRetryAfterMs } from "@/lib/batchRpc";

const tooMany = (retryAfter?: string) => ({
  ok: false,
  status: 429,
  headers: new Headers(retryAfter ? { "Retry-After": retryAfter } : {}),
  json: async () => ({}),
});
const ok = () => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => [{ jsonrpc: "2.0", result: { value: 1 }, id: 1 }],
});

let realFetch: typeof globalThis.fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("parseRetryAfterMs", () => {
  it("reads seconds and HTTP dates, caps at 60 s, and returns null for junk", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(parseRetryAfterMs("3", now)).toBe(3000);
    expect(parseRetryAfterMs("Thu, 10 Dec 2026 12:00:07 GMT", now)).toBe(7000);
    expect(parseRetryAfterMs("99999", now)).toBe(60_000);
    expect(parseRetryAfterMs("Thu, 10 Dec 2026 11:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfterMs("soon", now)).toBeNull();
    expect(parseRetryAfterMs(null, now)).toBeNull();
  });
});

describe("batchRpc 429", () => {
  it("an HTTP-date Retry-After is waited out (it used to parse to NaN and retry at once)", async () => {
    const f = vi.fn().mockResolvedValueOnce(tooMany("Thu, 10 Dec 2026 12:00:08 GMT")).mockResolvedValue(ok());
    globalThis.fetch = f as never;
    const { enqueue } = createBatchRpc({ endpoint: "http://x/api/rpc", batchWindowMs: 10, initialBackoffMs: 100 });
    const p = enqueue("getAccountInfo", ["a"]);
    await vi.advanceTimersByTimeAsync(50);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(1); // still waiting: the server said 8 s
    await vi.advanceTimersByTimeAsync(4000);
    expect(f).toHaveBeenCalledTimes(2);
    await p;
  });

  it("after giving up, the next batch waits for the server's Retry-After, not just the short own cooldown", async () => {
    const f = vi.fn().mockResolvedValueOnce(tooMany("20")).mockResolvedValue(ok());
    globalThis.fetch = f as never;
    const { enqueue } = createBatchRpc({ endpoint: "http://x/api/rpc", batchWindowMs: 10, initialBackoffMs: 100, maxRetries: 0 });
    const p1 = enqueue("getAccountInfo", ["a"]);
    await vi.advanceTimersByTimeAsync(50);
    await p1; // gave up at once (resolved with the -32005 body)
    expect(f).toHaveBeenCalledTimes(1);
    const p2 = enqueue("getAccountInfo", ["b"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f).toHaveBeenCalledTimes(1); // own cooldown was 100 ms; the server asked 20 s
    await vi.advanceTimersByTimeAsync(16_000);
    expect(f).toHaveBeenCalledTimes(2);
    await p2;
  });
});

describe("Retry button", () => {
  it("retryNow drops the cooldown and sends the queued read at once", async () => {
    const f = vi.fn().mockResolvedValueOnce(tooMany("30")).mockResolvedValue(ok());
    globalThis.fetch = f as never;
    const { enqueue, retryNow } = createBatchRpc({ endpoint: "http://x/api/rpc", batchWindowMs: 10, initialBackoffMs: 100, maxRetries: 0 });
    const p1 = enqueue("getAccountInfo", ["a"]);
    await vi.advanceTimersByTimeAsync(50);
    await p1;
    const p2 = enqueue("getAccountInfo", ["b"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f).toHaveBeenCalledTimes(1); // held back 30 s
    retryNow();
    await vi.advanceTimersByTimeAsync(50);
    expect(f).toHaveBeenCalledTimes(2);
    await p2;
  });
});
