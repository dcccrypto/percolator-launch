import { parseIp } from "@/lib/ip-blocklist";

/** Fail-closed sentinel matching get-client-ip.ts and existing middleware checks. */
export const UNKNOWN_IP = "unknown";

/**
 * Resolve the client IP from X-Forwarded-For (#3857).
 * Trusts the hop `depth` from the right only when the chain has at least `depth`
 * entries and that entry parses as a valid IP. Short chains, depth <= 0, or non-IP
 * hops return "unknown" instead of clamping to caller-written hop 0.
 */
export function resolveClientIp(xff: string | null, depth: number): string {
  if (depth <= 0 || !xff) return UNKNOWN_IP;
  const hops = xff.split(",").map((s) => s.trim());
  if (hops.length < depth) return UNKNOWN_IP;
  const hop = hops[hops.length - depth];
  if (!hop || !parseIp(hop)) return UNKNOWN_IP;
  return hop;
}
