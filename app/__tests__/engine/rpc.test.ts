// @vitest-environment node
import { describe, it, expect } from "vitest";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";

const res = (status: number) => new Response("{}", { status });
describe("rateLimitRetryFetch", () => {
  const run = (statuses: number[], retries = 3) => {
    const seen: number[] = []; let i = 0;
    const f = rateLimitRetryFetch({ retries, baseMs: 1, sleep: async (ms) => { seen.push(ms); }, fetchImpl: (async () => res(statuses[Math.min(i++, statuses.length - 1)])) as typeof fetch });
    return { f, seen, calls: () => i };
  };
  it("retries 429 and 5xx with growing backoff, then returns the first good response", async () => {
    const { f, seen, calls } = run([429, 503, 200]);
    expect((await f("http://x")).status).toBe(200);
    expect(calls()).toBe(3);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeGreaterThan(seen[0] * 0.9);
  });
  it("does not retry success or 4xx other than 429", async () => {
    for (const s of [200, 400, 404]) { const { f, calls } = run([s]); expect((await f("http://x")).status).toBe(s); expect(calls()).toBe(1); }
  });
  it("a node that takes a read and never answers: asked once more, then it is an error; a send is never given up", async () => {
    let n = 0; const hangs = (async (_: unknown, init?: RequestInit) => { n++; return new Promise<Response>((_ok, no) => { init?.signal?.addEventListener("abort", () => no(init.signal!.reason)); }); }) as typeof fetch, f = rateLimitRetryFetch({ readMs: 20, sleep: async () => {}, fetchImpl: hangs });
    await expect(f("http://x", { method: "POST", body: '{"method":"getAccountInfo"}' })).rejects.toThrow(); expect(n).toBe(2);
    let ended = false; void f("http://x", { method: "POST", body: '{"method":"sendTransaction"}' }).finally(() => { ended = true; }); await new Promise((x) => setTimeout(x, 80)); expect(ended).toBe(false); expect(n).toBe(3);
  });
  it("retries a dropped socket (fetch throws) and rethrows it once the retries are used up", async () => {
    let n = 0;
    const flaky = rateLimitRetryFetch({ retries: 3, baseMs: 1, sleep: async () => {}, fetchImpl: (async () => { if (n++ < 2) throw new TypeError("fetch failed"); return res(200); }) as typeof fetch });
    expect((await flaky("http://x")).status).toBe(200);
    expect(n).toBe(3);
    let m = 0;
    const dead = rateLimitRetryFetch({ retries: 2, baseMs: 1, sleep: async () => {}, fetchImpl: (async () => { m++; throw new TypeError("fetch failed"); }) as typeof fetch });
    await expect(dead("http://x")).rejects.toThrow("fetch failed");
    expect(m).toBe(3);
  });
  it("gives the last response back after the retries are used up (the caller sees the 429)", async () => {
    const { f, calls } = run([429], 2);
    expect((await f("http://x")).status).toBe(429);
    expect(calls()).toBe(3);
  });
});
