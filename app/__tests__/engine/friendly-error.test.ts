// @vitest-environment node
import { describe, it, expect } from "vitest";
import { mayStillLand } from "@/lib/engine/addons/launcher/flows";
import { friendlyRpcError, RATE_LIMITED_TEXT, UNCONFIRMED_TEXT } from "@/lib/engine/friendly-error";
describe("friendlyRpcError", () => {
  it("turns every rate-limit text the public RPC / proxy produces into one plain sentence", () => {
    for (const m of [
      '429 : {"jsonrpc":"2.0","error":{"code":-32429,"message":"Too many requests: the RPC is rate limited. Try again shortly."},"id":"x"}',
      "failed to get info for accounts A,B: Rate limited after retries",
      "Too many requests for a specific RPC call",
      "Server responded with 429 Too Many Requests",
    ]) expect(friendlyRpcError(new Error(m))).toBe(RATE_LIMITED_TEXT);
  });
  it("leaves every other message alone", () => {
    expect(friendlyRpcError(new Error("Only the market's creator can enable trading"))).toBe("Only the market's creator can enable trading");
    expect(friendlyRpcError("custom program error: 0x12")).toBe("custom program error: 0x12");
    // a bare 429 (an amount, a decimal, a code) or the words "rate limit" about a market parameter are not a network error
    for (const m of ["Insufficient funds: need 1.429 USDC", "Deposit of 429 USDC exceeds the cap", "custom program error: 429", "The funding rate limit for this market is 0.5%", "Order 4290 too large"]) expect(friendlyRpcError(new Error(m))).toBe(m);
  });
  it("a sent transaction that is not confirmed in time: plain words, no signature, and still recognised as one that may land", () => {
    const t = friendlyRpcError(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: 5abc"));
    expect(t).toBe(UNCONFIRMED_TEXT);
    expect(t).not.toMatch(/5abc|explorer/);
    expect(mayStillLand(t)).toBe(true);
  });
});
