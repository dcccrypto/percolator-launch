// @vitest-environment node
/**
 * Port of launch #3853: getClientIp must fail closed to "unknown" on short XFF chains
 * and must never read caller-settable x-real-ip, while preserving IPv6 /64 normalization
 * and port stripping for valid XFF hops.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const FAIL_CLOSED = "unknown";
const REAL = "203.0.113.7";
const SPOOF = "198.51.100.66";

function req(xff: string | null, realIp?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (xff !== null) headers["x-forwarded-for"] = xff;
  if (realIp !== undefined) headers["x-real-ip"] = realIp;
  return new NextRequest("http://localhost/api/x", { headers });
}

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.TRUSTED_PROXY_DEPTH;
  vi.resetModules();
});
afterEach(() => {
  if (saved === undefined) delete process.env.TRUSTED_PROXY_DEPTH;
  else process.env.TRUSTED_PROXY_DEPTH = saved;
  vi.restoreAllMocks();
});

async function ip(depth: string | undefined, xff: string | null, realIp?: string) {
  if (depth === undefined) delete process.env.TRUSTED_PROXY_DEPTH;
  else process.env.TRUSTED_PROXY_DEPTH = depth;
  const { getClientIp } = await import("@/lib/get-client-ip");
  return getClientIp(req(xff, realIp));
}

describe("getClientIp fails closed (#3853)", () => {
  it("depth 2 with a one-hop chain does not clamp to hop 0", async () => {
    expect(await ip("2", SPOOF)).toBe(FAIL_CLOSED);
  });

  it("rotating a short chain never yields a fresh key", async () => {
    const keys = new Set<string>();
    for (let i = 0; i < 10; i++) keys.add(await ip("3", `10.1.1.${i}, 10.2.2.${i}`));
    expect([...keys]).toEqual([FAIL_CLOSED]);
  });

  it("ignores x-real-ip when X-Forwarded-For is absent or invalid", async () => {
    expect(await ip(undefined, null, SPOOF)).toBe(FAIL_CLOSED);
    expect(await ip("1", "not-an-ip", SPOOF)).toBe(FAIL_CLOSED);
    expect(await ip("1", "", SPOOF)).toBe(FAIL_CLOSED);
  });

  it("trailing or empty X-Forwarded-For hop fails closed instead of shifting left", async () => {
    expect(await ip("1", `${SPOOF}, `)).toBe(FAIL_CLOSED);
    expect(await ip("1", `${SPOOF},`)).toBe(FAIL_CLOSED);
    expect(await ip("2", `${SPOOF}, , 10.0.0.9`)).toBe(FAIL_CLOSED);
  });

  it("preserves port stripping, IPv6 /64 normalization, and valid multi-hop peeling", async () => {
    expect(await ip("1", `${SPOOF}, ${REAL}:54321`, SPOOF)).toBe(REAL);
    expect(await ip("2", `${SPOOF}, ${REAL}, 10.0.0.9`)).toBe(REAL);
    expect(await ip("1", "[2001:db8:1:2::9]:443")).toBe("2001:db8:1:2::/64");
    expect(await ip("0", `${SPOOF}, ${REAL}`, SPOOF)).toBe(FAIL_CLOSED);
  });
});
