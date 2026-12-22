/**
 * ui-lp-withdraw-1222: the withdraw panel shows what the wallet receives from `simulateTransaction` with `accounts: { addresses: [token account] }`.
 * /api/rpc must forward that config untouched and answer with the upstream's post-state; if it dropped it the panel would never get an amount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

type PostFn = (req: NextRequest) => Promise<Response>;

describe("/api/rpc simulateTransaction keeps the accounts config", () => {
  const originalFetch = global.fetch;
  let POST: PostFn;
  const forwarded: unknown[] = [];

  beforeEach(async () => {
    vi.resetModules();
    forwarded.length = 0;
    global.fetch = vi.fn().mockImplementation(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}");
      forwarded.push(body);
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ data: ["AAAA", "base64"], lamports: 1 }] } } }) };
    }) as unknown as typeof fetch;
    ({ POST } = (await import("../../app/api/rpc/route")) as unknown as { POST: PostFn });
  });
  afterEach(() => { global.fetch = originalFetch; });

  it("forwards [tx, { accounts: { addresses }, sigVerify, replaceRecentBlockhash }] as sent, and returns the post-state", async () => {
    const cfg = { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", encoding: "base64", accounts: { encoding: "base64", addresses: ["11111111111111111111111111111112"] } };
    const req = new NextRequest("http://localhost/api/rpc", {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", "x-forwarded-for": "203.0.113.50" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "simulateTransaction", params: ["AQAB", cfg] }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.result.value.accounts[0].data[0]).toBe("AAAA");
    const sent = forwarded.find((b) => (b as { method?: string }).method === "simulateTransaction") as { params: unknown[] } | undefined;
    expect(sent).toBeTruthy();
    expect(sent!.params[1]).toMatchObject({ accounts: { addresses: ["11111111111111111111111111111112"] }, sigVerify: false, replaceRecentBlockhash: true });
  });
});
