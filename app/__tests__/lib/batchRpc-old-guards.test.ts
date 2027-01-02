// Browser RPC batching (lib/batchRpc.ts): every waiting read gets a real answer or an error, and equal reads
// that are not sent yet stay one. Cases from pull request #3868.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const reportRpcOutcome = vi.fn();
vi.mock("@/lib/rpc-health", async () => {
  const actual = await vi.importActual<typeof import("@/lib/rpc-health")>("@/lib/rpc-health");
  return { ...actual, reportRpcOutcome: (...a: unknown[]) => reportRpcOutcome(...a) };
});

import { createBatchRpc, getBatchRpc, invalidateRpcReadDedupe } from "@/lib/batchRpc";

const EP = "http://localhost/api/rpc";
const ok = (body: unknown) => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: new Headers(),
});
const status = (s: number, headers: Record<string, string> = {}) => ({
  ok: s >= 200 && s < 300,
  status: s,
  json: async () => {
    throw new SyntaxError("Unexpected end of JSON input");
  },
  headers: new Headers(headers),
});

describe("batched RPC reads", () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.useFakeTimers();
    reportRpcOutcome.mockClear();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("a wrong-shaped answer to a batch gives every waiting read an error, not an empty result", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(ok({ oops: true }));
    const { enqueue } = createBatchRpc({ endpoint: EP, batchWindowMs: 10 });
    const p1 = enqueue("getAccountInfo", ["a"]);
    const p2 = enqueue("getAccountInfo", ["b"]);
    await vi.advanceTimersByTimeAsync(20);
    for (const [i, p] of [p1, p2].entries()) {
      const r = JSON.parse(await p);
      expect(r.error).toEqual({ code: -32603, message: "Unexpected non-array response" });
      expect(r.id).toBe(i + 1);
    }
  });

  it("after a failed batch new reads wait out the pause instead of hitting the server again", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(ok([{ jsonrpc: "2.0", result: "late", id: 2 }]));
    globalThis.fetch = f;
    const { enqueue } = createBatchRpc({
      endpoint: EP,
      batchWindowMs: 10,
      maxServerErrorRetries: 0,
      initialBackoffMs: 1000,
    });
    const p1 = enqueue("getAccountInfo", ["a"]);
    const a1 = expect(p1).rejects.toThrow("HTTP 503");
    await vi.advanceTimersByTimeAsync(20);
    await a1;
    // Within cooldown: a new read queues and does not fire
    const p2 = enqueue("getAccountInfo", ["b"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(JSON.parse(await p2).result).toBe("late");
    expect(f).toHaveBeenCalledTimes(2);
  });

  describe("batchFetch", () => {
    const post = (body: unknown, extra: RequestInit = {}) => ({
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...extra,
    });

    it("a request sent without an id still gets its answer", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(ok([{ jsonrpc: "2.0", result: 5, id: 1 }]));
      const { batchFetch } = createBatchRpc({ endpoint: EP, batchWindowMs: 10 });
      const pr = batchFetch(new URL(EP), post({ method: "getAccountInfo", params: ["a"] }));
      await vi.advanceTimersByTimeAsync(20);
      expect((await (await pr).json()).id).toBe(1);
    });

    it("a request given as a Request object with a byte body is answered under its own id", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(ok([{ jsonrpc: "2.0", result: 9, id: 1 }]));
      const { batchFetch } = createBatchRpc({ endpoint: EP, batchWindowMs: 10 });
      const body = new TextEncoder().encode(JSON.stringify({ id: "x", method: "getAccountInfo" }));
      const pr = batchFetch(new Request(EP, { method: "POST", body: "{}" }), { method: "POST", body });
      await vi.advanceTimersByTimeAsync(20);
      expect(await (await pr).json()).toMatchObject({ id: "x", result: 9 });
    });

    it("sends and other requests that cannot be batched go straight through", async () => {
      const f = vi.fn().mockResolvedValue(new Response("{}"));
      globalThis.fetch = f;
      const { batchFetch } = createBatchRpc({ endpoint: EP });
      await batchFetch(EP, post({ id: 1, method: "sendTransaction", params: [] }));
      await batchFetch(EP, { method: "GET" });
      await batchFetch(EP, { method: "POST" });
      await batchFetch(EP, post("not json"));
      await batchFetch(EP, post([{ id: 1, method: "getAccountInfo" }]));
      await batchFetch(EP, post({ id: 1 }));
      expect(f).toHaveBeenCalledTimes(6);
    });
  });

  it("a read that is not sent yet stays shared after a transaction (batchRpc-chunking.test.ts has the one under way)", async () => {
    const f = vi.fn().mockImplementation(async (_u: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { id: number }[];
      return ok(body.map((b) => ({ jsonrpc: "2.0", result: b.id, id: b.id })));
    });
    globalThis.fetch = f;
    const { enqueue, invalidateInflightDedupe } = createBatchRpc({ endpoint: EP, batchWindowMs: 10 });
    const a = enqueue("getAccountInfo", ["a"]);
    expect(enqueue("getAccountInfo", ["a"])).toBe(a);
    invalidateInflightDedupe();
    expect(enqueue("getAccountInfo", ["a"])).toBe(a);
    await vi.advanceTimersByTimeAsync(20);
    await a;
  });

  it("the server cannot use the browser batcher, and the browser gets exactly one", async () => {
    expect(() => invalidateRpcReadDedupe()).not.toThrow(); // no instance yet
    vi.stubGlobal("window", undefined);
    expect(() => getBatchRpc()).toThrow("only available on the client");
    vi.stubGlobal("window", { location: { origin: "http://localhost" } });
    const a = getBatchRpc();
    expect(getBatchRpc()).toBe(a);
    expect(() => invalidateRpcReadDedupe()).not.toThrow();
  });
});
