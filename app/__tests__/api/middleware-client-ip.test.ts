// @vitest-environment node
/**
 * Port of launch #3857: middleware client-IP resolution must fail closed on short
 * X-Forwarded-For chains and non-IP hops (never clamp to caller-written hop 0 or
 * mint rate-limit keys from unvalidated strings), while keeping IPv6 /64 bucketing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

type MiddlewareFn = (req: NextRequest) => Promise<Response>;

function req(xff: string | null, extra: Record<string, string> = {}): NextRequest {
  const headers: Record<string, string> = { ...extra };
  if (xff !== null) headers["x-forwarded-for"] = xff;
  return new NextRequest("http://localhost/api/markets", { headers });
}

async function load(env: Record<string, string | undefined>): Promise<MiddlewareFn> {
  vi.resetModules();
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.IP_BLOCKLIST;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const mod = await import("@/middleware");
  return mod.middleware as unknown as MiddlewareFn;
}

async function count429(mw: MiddlewareFn, n: number, xff: (i: number) => string | null, extra = {}) {
  let blocked = 0;
  for (let i = 0; i < n; i++) {
    const res = await mw(req(xff(i), extra));
    if (res.status === 429) blocked++;
  }
  return blocked;
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("middleware rate limiter — client IP resolution (#3857)", () => {
  it("short chain rotating hop 0 collapses into one shared bucket (depth 2)", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "2" });
    const blocked = await count429(mw, 130, (i) => `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`);
    expect(blocked).toBeGreaterThan(0);
  });

  it("non-IP trusted hop collapses into the shared bucket", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "1" });
    expect(await count429(mw, 130, (i) => `garbage-${i}`)).toBeGreaterThan(0);
  });

  it("trailing comma (empty rightmost hop) collapses into the shared bucket", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "1" });
    expect(await count429(mw, 130, (i) => `10.2.0.${i + 1}, `)).toBeGreaterThan(0);
  });

  it("correctly sized chain: caller prefix ignored; distinct clients keep distinct buckets", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "2" });
    expect(await count429(mw, 130, (i) => `6.6.6.${(i % 250) + 1}, 1.1.1.1, 9.9.9.9`)).toBeGreaterThan(0);

    const mw2 = await load({ TRUSTED_PROXY_DEPTH: "2" });
    expect(await count429(mw2, 130, (i) => `20.0.${Math.floor(i / 250)}.${(i % 250) + 1}, 9.9.9.9`)).toBe(0);
  });

  it("IPv6 addresses in the same /64 still share one rate-limit bucket", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "1" });
    expect(await count429(mw, 130, (i) => `2001:db8:abcd:1::${(i + 1).toString(16)}`)).toBe(10);
  });
});

describe("middleware IP blocklist — client IP resolution (#3857)", () => {
  it("short chain does not clamp to caller-written hop 0", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "2", IP_BLOCKLIST: "9.9.9.9" });
    expect((await mw(req("9.9.9.9"))).status).not.toBe(403);
  });

  it("correctly sized chain: blocked IP at trusted hop is 403; prefix IP is ignored", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "2", IP_BLOCKLIST: "9.9.9.9" });
    expect((await mw(req("9.9.9.9, 8.8.8.8"))).status).toBe(403);
    expect((await mw(req("9.9.9.9, 1.1.1.1, 8.8.8.8"))).status).not.toBe(403);
  });

  it("exact IPv6 blocklist rule still matches valid IPv6 client hop", async () => {
    const mw = await load({ TRUSTED_PROXY_DEPTH: "1", IP_BLOCKLIST: "2001:db8::1" });
    expect((await mw(req("2001:db8::1"))).status).toBe(403);
    expect((await mw(req("2001:db8::2"))).status).not.toBe(403);
  });
});
