// @vitest-environment node
/**
 * The shared limit store away (no Upstash: our own store in one place). The real clients against a store that answers, one that
 * is gone and one that takes the call and never answers: the faucet closes, reading goes on, and nothing waits on it for long.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { NextRequest } from "next/server";

type Store = { url: string; calls: number; close: () => Promise<void> };
async function store(answer: "ok" | "hang"): Promise<Store> {
  const s = { url: "", calls: 0, close: async () => {} };
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      s.calls++;
      if (answer === "hang") return;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify((JSON.parse(body) as unknown[]).map(() => ({ result: [5, 10] }))));
    });
  });
  await new Promise<void>((done) => srv.listen(0, "127.0.0.1", () => done()));
  s.url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  s.close = () => new Promise<void>((done) => { srv.close(() => done()); srv.closeAllConnections(); });
  return s;
}
async function gone(): Promise<string> {
  const s = await store("ok");
  await s.close();
  return s.url;
}
const point = (url: string) => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t".repeat(64));
};

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the limit store away", () => {
  it("answering: the faucet is open", async () => {
    const s = await store("ok");
    point(s.url);
    const { checkFundRateLimit } = await import("@/lib/fund-ip-rate-limit");
    expect((await checkFundRateLimit("203.0.113.1")).allowed).toBe(true);
    expect(s.calls).toBe(1);
    await s.close();
  });

  it("gone: the faucet is closed, a reading route counts for itself", async () => {
    point(await gone());
    const { checkFundRateLimit } = await import("@/lib/fund-ip-rate-limit");
    const { createUpstashRateLimiter } = await import("@/lib/upstash-rate-limit");
    const fund = await checkFundRateLimit("203.0.113.1");
    expect(fund.allowed).toBe(false);
    expect(fund.retryAfter).toBeGreaterThan(0);
    const read = createUpstashRateLimiter({ limit: 2, windowMs: 60_000, prefix: "rl:read" });
    const seen = [];
    for (let i = 0; i < 3; i++) seen.push((await read.check("a")).allowed);
    expect(seen).toEqual([true, true, false]);
  });

  it("hanging: the faucet is closed in under 4 s, and the next call does not wait", { timeout: 20_000 }, async () => {
    const s = await store("hang");
    point(s.url);
    const { checkFundRateLimit } = await import("@/lib/fund-ip-rate-limit");
    let began = Date.now();
    expect((await checkFundRateLimit("203.0.113.1")).allowed).toBe(false);
    expect(Date.now() - began).toBeLessThan(4_000);
    const calls = s.calls;
    began = Date.now();
    expect((await checkFundRateLimit("203.0.113.1")).allowed).toBe(false);
    expect(Date.now() - began).toBeLessThan(100);
    expect(s.calls).toBe(calls);
    await s.close();
  });

  it("hanging: a page's call is still served, and only the first one waits", { timeout: 20_000 }, async () => {
    const s = await store("hang");
    point(s.url);
    const { middleware } = await import("@/middleware");
    const call = () => middleware(new NextRequest("http://localhost/api/markets", { headers: { "x-forwarded-for": "203.0.113.2" } }));
    let began = Date.now();
    expect((await call()).status).not.toBe(429);
    expect(Date.now() - began).toBeLessThan(4_000);
    began = Date.now();
    expect((await call()).status).not.toBe(429);
    expect(Date.now() - began).toBeLessThan(200);
    await s.close();
  });

  it("gone: the closed dex's faucet is closed too, before anything is asked of the chain", async () => {
    point(await gone());
    vi.doMock("@/app/api/lean/faucet/core", () => ({ claim: vi.fn(), faucetEnabled: vi.fn(), readFaucetKey: () => ({}), sameOrigin: () => true, faucetUnits: () => 0n }));
    const { POST } = await import("@/app/api/lean/faucet/route");
    const core = await import("@/app/api/lean/faucet/core");
    const res = await POST(new NextRequest("http://localhost/api/lean/faucet", { method: "POST", body: JSON.stringify({ wallet: "W", mint: "M" }) }));
    expect(res.status).toBe(429);
    expect(core.claim).not.toHaveBeenCalled();
    vi.doUnmock("@/app/api/lean/faucet/core");
  });

  it("not set up (local, CI): the faucet counts in memory as before", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const { checkFundRateLimit } = await import("@/lib/fund-ip-rate-limit");
    expect((await checkFundRateLimit("203.0.113.1")).allowed).toBe(true);
  });
});
