/**
 * What a user sees for a failed read or send. A rate-limited public RPC answers with JSON-RPC text ("429 : {\"jsonrpc\":...,\"message\":\"Too many requests: the RPC is rate limited...\"}"
 * or "Rate limited after retries"): that is the network being busy, not something the user did, and nothing was changed.
 */
export const RATE_LIMITED_TEXT = "The network is busy. Wait a moment and try again. If you had just sent something, check the page first.";
// "429" only as an HTTP/JSON-RPC status ("429 :", "responded with 429", "status 429", -32429), never as a bare number: an amount or a program code can contain 429
const RATE = /(?:^|status(?: code)?:? |responded with |http )429\b(?! ?(?:\.|,)?\d)|-32429|too many requests|rate[ -]limited|rate[ -]limit(?:s|ing)? (?:exceeded|reached|hit)|rate limited after retries|upstream rpc request failed|rpc upstream unavailable/i;
/** the RPC is rate limited or not reachable for a moment (never a program's refusal) */
export const isBusyError = (e: unknown): boolean => { const m = e instanceof Error ? e.message : String(e); return !UNCONFIRMED.test(m) && RATE.test(m); };
/** a sent transaction whose confirmation did not come in time. "may still land" stays in the text: callers match on it before they offer another try */
export const UNCONFIRMED_TEXT = "Not confirmed yet: it may still land. Check the page before you try again.";
const UNCONFIRMED = /^confirmation timeout \(\d+s\)/i;
export function friendlyRpcError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return UNCONFIRMED.test(m) ? UNCONFIRMED_TEXT : RATE.test(m) ? RATE_LIMITED_TEXT : m;
}
