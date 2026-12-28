/**
 * Trusted-proxy-aware client IP extractor.
 *
 * Uses `TRUSTED_PROXY_DEPTH` (parsed by lib/trusted-proxy-depth.ts, the same parser
 * middleware.ts uses) to pick the client hop from `x-forwarded-for` (rightmost hop is
 * most-trusted). Fails closed to "unknown" when depth is 0 (#3483), when the chain is
 * shorter than PROXY_DEPTH, or when the chosen hop is not a valid IP; never reads
 * caller-settable `x-real-ip` (#3853).
 *
 * What comes back names a CALLER: over IPv6 one connection is given a whole /64, so all of those addresses are one (normalizeAddress).
 */
import { isIPv4, isIPv6 } from "net";
import type { NextRequest } from "next/server";
import { normalizeAddress } from "@/lib/chart/ws-guards";
import { trustedProxyDepth } from "@/lib/trusted-proxy-depth";

function isValidIp(s: string): boolean {
  return isIPv4(s) || isIPv6(s);
}

/** some proxies write the port too: 1.2.3.4:5678, [2001:db8::1]:5678 */
const bare = (s: string): string => /^\[([^\]]+)\](?::\d+)?$/.exec(s)?.[1] ?? /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(s)?.[1] ?? s;

export function getClientIp(req: NextRequest): string {
  const PROXY_DEPTH = trustedProxyDepth();
  // No proxy in front: every forwarded header came from the caller (#3483).
  if (PROXY_DEPTH === 0) return "unknown";

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const ips = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    // Peel PROXY_DEPTH trusted hops from the right; never clamp a short chain to hop 0 (#3853).
    if (ips.length >= PROXY_DEPTH) {
      const candidate = ips[ips.length - PROXY_DEPTH];
      const ip = candidate ? bare(candidate) : "";
      if (isValidIp(ip)) return normalizeAddress(ip);
    }
  }

  return "unknown";
}

