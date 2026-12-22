/**
 * What a user sees for a failed read or send. A rate-limited public RPC answers with JSON-RPC text ("429 : {\"jsonrpc\":...,\"message\":\"Too many requests: the RPC is rate limited...\"}"
 * or "Rate limited after retries"): that is the network being busy, not something the user did, and nothing was changed.
 */
export const RATE_LIMITED_TEXT = "The network is busy right now (the public RPC is rate limited). This is not caused by anything you did. Wait a moment and try again; if you had just sent a step, check the page before sending it twice.";
// "429" only as an HTTP/JSON-RPC status ("429 :", "responded with 429", "status 429", -32429), never as a bare number: an amount or a program code can contain 429
const RATE = /(?:^|status(?: code)?:? |responded with |http )429\b(?! ?(?:\.|,)?\d)|-32429|too many requests|rate[ -]limited|rate[ -]limit(?:s|ing)? (?:exceeded|reached|hit)|rate limited after retries|upstream rpc request failed|rpc upstream unavailable/i;
export function friendlyRpcError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return RATE.test(m) ? RATE_LIMITED_TEXT : m;
}
