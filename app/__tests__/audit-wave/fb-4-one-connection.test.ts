// @vitest-environment node
/** Final review, pack B, 4: over IPv6 one connection has 2^64 addresses. All of them are one caller, for the faucet, the feeds and the limits in front of every route. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/get-client-ip";
import { ipAllowed } from "@/app/api/lean/faucet/core";

const ipOf = (xff: string) => getClientIp(new NextRequest("https://x.test/api/lean/faucet", { headers: { "x-forwarded-for": xff } }));
beforeEach(() => { delete process.env.TRUSTED_PROXY_DEPTH; });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("who a caller is", () => {
  it("every address of a /64 is the same one, however it is written; the next /64 is another", () => {
    const one = ipOf("2001:db8:1:2::1");
    for (const x of ["2001:db8:1:2::ffff", "2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd", "[2001:db8:1:2::9]:443"]) expect(ipOf(x)).toBe(one);
    expect(ipOf("2001:db8:1:3::1")).not.toBe(one);
  });
  it("IPv4 addresses stay as they are, one by one; one written as IPv6 is that IPv4 address", () => {
    expect(ipOf("198.51.100.7")).toBe("198.51.100.7"); expect(ipOf("198.51.100.8")).toBe("198.51.100.8"); expect(ipOf("::ffff:198.51.100.7")).toBe("198.51.100.7");
  });
  it("caller-settable x-real-ip is ignored, and malformed or trailing-empty XFF stays unknown", () => {
    const real = (v: string) => getClientIp(new NextRequest("https://x.test/", { headers: { "x-real-ip": v } }));
    expect(real("2001:db8:1:2::1")).toBe("unknown"); expect(real("2001:db8:1:2::2")).toBe("unknown");
    expect(ipOf("junk:::")).toBe("unknown"); expect(ipOf("198.51.100.7, ")).toBe("unknown");
  });
  it("a test machine that is let through by its IPv6 address still is", () => {
    const env = { LEAN_FAUCET_IP_ALLOW: "192.0.2.1, 2001:db8:1:2::5" } as unknown as NodeJS.ProcessEnv;
    expect(ipAllowed(ipOf("2001:db8:1:2::5"), env)).toBe(true); expect(ipAllowed("192.0.2.1", env)).toBe(true); expect(ipAllowed(ipOf("2001:db8:1:3::5"), env)).toBe(false);
  });
});

it("the limit in front of the routes: addresses of one /64 share one count, another connection has its own", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", ""); vi.resetModules(); vi.spyOn(console, "warn").mockImplementation(() => {});
  const { middleware } = await import("@/middleware");
  const ask = async (ip: string) => (await middleware(new NextRequest("http://localhost/api/markets", { headers: { "x-forwarded-for": ip } })))!.status;
  let ok = 0; for (let i = 1; i <= 200; i++) if ((await ask(`2001:db8:7:7::${i.toString(16)}`)) !== 429) ok++;
  expect(ok).toBe(120); expect(await ask("2001:db8:7:8::1")).not.toBe(429);
});
