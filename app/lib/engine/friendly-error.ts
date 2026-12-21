/**
 * What a user sees for a failed read or send. A rate-limited public RPC answers with JSON-RPC text ("429 : {\"jsonrpc\":...,\"message\":\"Too many requests: the RPC is rate limited...\"}"
 * or "Rate limited after retries"): that is the network being busy, not something the user did, and nothing was changed.
 */
export const RATE_LIMITED_TEXT = "The network is busy right now (the public RPC is rate limited). Nothing was changed; this retries by itself, or try again in a moment.";
const RATE = /\b429\b|-32429|too many requests|rate[ -]?limit/i;
export function friendlyRpcError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return RATE.test(m) ? RATE_LIMITED_TEXT : m;
}
