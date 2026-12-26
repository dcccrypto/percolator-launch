import { describe, it, expect, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/get-client-ip";

describe("Idea #19: getClientIp falls through to spoofable X-Real-IP when X-Forwarded-For entry fails isValidIp", () => {
  const prevDepth = process.env.TRUSTED_PROXY_DEPTH;
  afterEach(() => {
    if (prevDepth === undefined) delete process.env.TRUSTED_PROXY_DEPTH;
    else process.env.TRUSTED_PROXY_DEPTH = prevDepth;
  });

  it("19a-repro: with TRUSTED_PROXY_DEPTH=2 and 1 proxy hop, attacker sends XFF='garbage' + spoofed X-Real-IP and rotates rate-limit IP freely", () => {
    process.env.TRUSTED_PROXY_DEPTH = "2";
    // Proxy appended the real client IP 203.0.113.5 to attacker's XFF="garbage", and forwarded attacker's X-Real-IP="198.51.100.77"
    const req = new NextRequest("https://devnet.percolator.trade/api/lean/faucet", {
      headers: {
        "x-forwarded-for": "garbage, 203.0.113.5",
        "x-real-ip": "198.51.100.77",
      },
    });
    const ip = getClientIp(req);
    // Expected: must NEVER return attacker-controlled X-Real-IP "198.51.100.77" when XFF was present!
    expect(ip).not.toBe("198.51.100.77");
  });

  it("19b-repro: with TRUSTED_PROXY_DEPTH=1 and proxy-formatted ip:port in XFF, attacker spoofs X-Real-IP", () => {
    process.env.TRUSTED_PROXY_DEPTH = "1";
    const req = new NextRequest("https://devnet.percolator.trade/api/lean/faucet", {
      headers: {
        "x-forwarded-for": "203.0.113.5:54321",
        "x-real-ip": "198.51.100.88",
      },
    });
    const ip = getClientIp(req);
    expect(ip).not.toBe("198.51.100.88");
  });

  it("19-control: with TRUSTED_PROXY_DEPTH=1 and clean XFF='1.1.1.1, 203.0.113.5', returns rightmost proxy-appended IP 203.0.113.5", () => {
    process.env.TRUSTED_PROXY_DEPTH = "1";
    const req = new NextRequest("https://devnet.percolator.trade/api/lean/faucet", {
      headers: {
        "x-forwarded-for": "1.1.1.1, 203.0.113.5",
        "x-real-ip": "198.51.100.77",
      },
    });
    expect(getClientIp(req)).toBe("203.0.113.5");
  });
});
