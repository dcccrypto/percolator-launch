/**
 * ux-1209 F1 + F4 (AUDIT.md): a fresh wallet's SOL step must never end in raw RPC JSON, and the Fund modal must not
 * pop over the creator wizard or other non-trading pages.
 */
import { describe, it, expect } from "vitest";
import { solAirdropFailureCopy, SOL_WEB_FAUCET_URL, faucetModalAutoOpenRoute } from "@/lib/devnet-faucet-ux";

const RAW_410 =
  '410 : {"jsonrpc":"2.0","error":{"code": 410, "message":"The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com"}, "id": "feaa251e-9851-4743-8787-f62f24e7f0ce" }';

describe("solAirdropFailureCopy (F1)", () => {
  it("maps the public faucet's 410 'faucet is closed' answer to plain language, no JSON", () => {
    const c = solAirdropFailureCopy(new Error(RAW_410));
    expect(c.kind).toBe("closed");
    expect(c.message).not.toMatch(/jsonrpc|\{|\}|410/);
    expect(c.message).toMatch(/faucet\.solana\.com/);
    expect(c.message).toMatch(/your address/i);
  });
  it("maps a 429 / rate limit to plain language", () => {
    const c = solAirdropFailureCopy(new Error('429 Too Many Requests: {"jsonrpc":"2.0","error":{"code":429,"message":"You\'ve either reached your airdrop limit today"}}'));
    expect(c.kind).toBe("limited");
    expect(c.message).not.toMatch(/jsonrpc|\{/);
  });
  it("never passes an unknown raw error through", () => {
    const c = solAirdropFailureCopy(new Error('{"code":-32603,"message":"Internal error"}'));
    expect(c.kind).toBe("failed");
    expect(c.message).not.toMatch(/\{|-32603/);
    expect(c.message).toMatch(/faucet\.solana\.com/);
  });
  it("keeps the app's own plain pending message", () => {
    const msg = "Your test SOL is on its way but not confirmed yet. Check your balance in a minute before trying again.";
    expect(solAirdropFailureCopy(new Error(msg)).message).toBe(msg);
  });
  it("points at the official web faucet", () => {
    expect(SOL_WEB_FAUCET_URL).toBe("https://faucet.solana.com");
  });
});

describe("faucetModalAutoOpenRoute (F4)", () => {
  it.each(["/", "/markets", "/trade", "/trade/2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT", "/portfolio"])("opens on %s", (p) => {
    expect(faucetModalAutoOpenRoute(p)).toBe(true);
  });
  it.each(["/create", "/create?mint=abc", "/my-markets", "/earn", "/stake", "/faucet", "/developers", "/leaderboard"])("stays shut on %s", (p) => {
    expect(faucetModalAutoOpenRoute(p)).toBe(false);
  });
  it("treats a missing pathname as no auto-open", () => {
    expect(faucetModalAutoOpenRoute(null)).toBe(false);
  });
});
