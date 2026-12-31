// @vitest-environment node
/**
 * Port of launch #3915: batchRpc parses Retry-After as delta-seconds or HTTP-date,
 * clamps to maxBackoffMs, and falls back to exponential backoff on invalid/negative values
 * instead of spinning with setTimeout(..., NaN).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createBatchRpc } from "@/lib/batchRpc";

const ENDPOINT = "http://localhost/api/rpc";

function r429(retryAfter?: string) {
  const headers = new Headers();
  if (retryAfter !== undefined) headers.set("Retry-After", retryAfter);
  return { ok: false, status: 429, json: async () => ({}), headers };
}

describe("batchRpc Retry-After (#3915)", () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T00:00:00Z"));
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  async function callsWithin1s(header: string | undefined) {
    const f = vi.fn(async () => r429(header));
    globalThis.fetch = f as unknown as typeof fetch;
    const rpc = createBatchRpc({ endpoint: ENDPOINT, batchWindowMs: 50, initialBackoffMs: 1000 });
    rpc.enqueue("getAccountInfo", ["a"]).catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    return f.mock.calls.length;
  }

  it("honours HTTP-date Retry-After without spinning", async () => {
    const date = new Date(Date.now() + 10_000).toUTCString();
    expect(await callsWithin1s(date)).toBeLessThanOrEqual(2);
  });

  it("falls back to backoff on junk or negative Retry-After", async () => {
    expect(await callsWithin1s("soon")).toBeLessThanOrEqual(2);
    expect(await callsWithin1s("-5")).toBeLessThanOrEqual(2);
  });

  it("clamps huge Retry-After to maxBackoffMs", async () => {
    const f = vi.fn(async () => r429("86400"));
    globalThis.fetch = f as unknown as typeof fetch;
    const rpc = createBatchRpc({ endpoint: ENDPOINT, maxBackoffMs: 5000, maxRetries: 1 });
    const p = rpc.enqueue("getAccountInfo", ["a"]);
    await vi.advanceTimersByTimeAsync(50 + 4000);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000 * 0.3 + 1100);
    expect(f).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await p).error.code).toBe(-32005);
  });

  it("still honours valid delta-seconds Retry-After", async () => {
    const f = vi.fn(async () => r429("2"));
    globalThis.fetch = f as unknown as typeof fetch;
    const rpc = createBatchRpc({ endpoint: ENDPOINT, initialBackoffMs: 100, maxRetries: 1 });
    rpc.enqueue("getAccountInfo", ["a"]).catch(() => {});
    await vi.advanceTimersByTimeAsync(50 + 1900);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
