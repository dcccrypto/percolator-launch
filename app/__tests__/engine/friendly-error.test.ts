// @vitest-environment node
import { describe, it, expect } from "vitest";
import { mayStillLand } from "@/lib/engine/addons/launcher/flows";
import { CANCELLED_TEXT, friendlyRpcError, RATE_LIMITED_TEXT, UNCONFIRMED_TEXT } from "@/lib/engine/friendly-error";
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
    expect(friendlyRpcError("custom program error: 0x12")).toBe("The network refused this. No money moved. Reload the page and try again.");
    // a bare 429 (an amount, a decimal, a code) or the words "rate limit" about a market parameter are not a network error
    for (const m of ["Insufficient funds: need 1.429 USDC", "Deposit of 429 USDC exceeds the cap", "custom program error: 429", "The funding rate limit for this market is 0.5%", "Order 4290 too large"]) expect(friendlyRpcError(new Error(m))).toBe(m);
  });
  it("no answer to the first read, too little SOL, too little USDC: said in plain words, without the internals", () => {
    expect(friendlyRpcError(new Error("the RPC did not answer the cluster check (getGenesisHash): refusing to continue"))).toBe("The network is busy.");
    const sol = friendlyRpcError(new Error("Insufficient SOL for transaction fees and account rent. Balance: 0.000400 SOL, Required: ~0.012778 SOL (base fee: 10000 lamports + priority fee: 100000 lamports + ~0.002657 SOL account rent). Please add at least 0.012378 SOL to your wallet."));
    expect(sol).toBe("Not enough SOL for the network fee: you have 0.0004, this needs about 0.0128. Get free test SOL on the Faucet page.");
    expect(friendlyRpcError(new Error("create account + deposit: token refused: custom 1 (1)"))).toBe("Not enough USDC for this amount.");
    expect(friendlyRpcError(new Error("the RPC is not devnet (genesis 5eykt4Us...): refusing"))).toMatch(/not devnet/); // a wrong network is never called busy
  });
  it("an order or a withdrawal the collateral does not cover: no codes, no internals", () => {
    const e = (c: number, w: string) => friendlyRpcError(new Error(`buy on a risk-controlled market: ${w} (${c})`));
    expect(e(107, "not enough margin on one side of this trade: try a smaller size or add collateral")).toBe("There is not enough margin for this size. No money moved. Try a smaller one, or add collateral.");
    expect(e(108, "not enough free funds on one side of this trade: try a smaller size or add collateral")).toBe("There is not enough margin for this size. No money moved. Try a smaller one, or add collateral.");
    expect(friendlyRpcError(new Error("withdraw: core refused: insufficientFunds (108): not enough money"))).toBe("Not enough free collateral for this amount. No money moved. Try a smaller amount.");
  });
  it("a sent transaction that is not confirmed in time: plain words, no signature, and still recognised as one that may land", () => {
    const t = friendlyRpcError(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: 5abc"));
    expect(t).toBe(UNCONFIRMED_TEXT);
    expect(t).not.toMatch(/5abc|explorer/);
    expect(mayStillLand(t)).toBe(true);
  });
  it("a wallet's bare \"Cancelled\" (three times in one visit on /stake, 30 Dec) and Privy's \"The user rejected\": in our words; a longer text with that word keeps its own", () => {
    for (const m of ["Cancelled", "canceled", " Cancelled. "]) expect(friendlyRpcError(new Error(m))).toBe(CANCELLED_TEXT);
    expect(friendlyRpcError("Cancelled")).toBe(CANCELLED_TEXT);
    expect(friendlyRpcError(new Error("The user rejected the request"))).toBe("You declined in your wallet.");
    expect(friendlyRpcError(new Error("User rejected the request."))).toBe("You declined in your wallet.");
    for (const m of ["Cancelled orders are listed below", "The withdrawal was cancelled in another window.", "request cancelled, this transaction may still land"]) expect(friendlyRpcError(new Error(m))).toBe(m);
  });
});
