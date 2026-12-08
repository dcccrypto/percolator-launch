// @vitest-environment node
/** v22dev 10a: the app's devnet RPC list (lib/rpc-upstreams.ts appDevnetRpcUrls / appUpstreams) and per-endpoint backoff. Fake hosts/keys. */
import { describe, expect, it } from "vitest";
import * as up from "@/lib/rpc-upstreams";

const ONF = "https://solana-devnet.api.onfinality.io/public";
const PUB = "https://api.devnet.solana.com";
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const list = (e: Record<string, string>) => (up as unknown as { appDevnetRpcUrls: (e: NodeJS.ProcessEnv) => string[] }).appDevnetRpcUrls(env(e));

describe("appDevnetRpcUrls", () => {
  it("no env: the keyless list, api.devnet.solana.com first (lowest latency), then OnFinality public", () => {
    expect(list({})).toEqual([PUB, ONF]);
  });

  it("ignores every keyed / browser-bundled source (keeper Helius key, NEXT_PUBLIC_*)", () => {
    expect(
      list({
        HELIUS_DEVNET_API_KEY: "KEEPERKEY-123456",
        HELIUS_API_KEY: "KEEPERKEY-123456",
        NEXT_PUBLIC_HELIUS_RPC_URL: "https://devnet.helius-rpc.com/?api-key=KEEPERKEY-123456",
        NEXT_PUBLIC_SOLANA_RPC_URL: "https://x.rpcpool.com/TOKEN1234567890",
        NEXT_PUBLIC_DEVNET_RPC_FALLBACK_URLS: "https://leak.test/",
      }),
    ).toEqual([PUB, ONF]);
  });

  it("APP_DEVNET_RPC_URLS: ordered, deduplicated, https only, public appended last", () => {
    expect(list({ APP_DEVNET_RPC_URLS: "https://a.test/K1234567, https://b.test/?api-key=K2,https://a.test/K1234567,http://c.test" })).toEqual([
      "https://a.test/K1234567",
      "https://b.test/?api-key=K2",
      PUB,
    ]);
    expect(list({ APP_DEVNET_RPC_URLS: `${PUB},https://a.test/x` })).toEqual(["https://a.test/x", PUB]);
    expect(list({ APP_DEVNET_RPC_URLS: `${ONF}` })).toEqual([ONF, PUB]);
  });

  it("APP_DEVNET_RPC_URLS wins over the older single-URL names", () => {
    expect(list({ APP_DEVNET_RPC_URLS: "https://a.test/x", APP_DEVNET_RPC_URL: "https://old.test/", DEVNET_RPC_URL: "https://older.test/" })).toEqual([
      "https://a.test/x",
      PUB,
    ]);
  });

  it("older settings keep working: single URL first, then the keyless list (or DEVNET_RPC_FALLBACK_URLS exactly, as before)", () => {
    expect(list({ APP_DEVNET_RPC_URL: "https://old.test/" })).toEqual(["https://old.test/", PUB, ONF]);
    expect(list({ DEVNET_RPC_URL: "https://older.test/" })).toEqual(["https://older.test/", PUB, ONF]);
    expect(list({ DEVNET_RPC_URL: "https://older.test/", DEVNET_RPC_FALLBACK_URLS: "https://f.test/" })).toEqual(["https://older.test/", "https://f.test/"]);
    // A local validator / fork (http) as the server-only SOLANA_RPC_URL still works for local dev and E2E.
    expect(list({ SOLANA_RPC_URL: "http://127.0.0.1:8899" })).toEqual(["http://127.0.0.1:8899", PUB, ONF]);
  });

  it("appUpstreams: first is primary; built-in keyless endpoints skip the genesis probe, a configured fallback does not", () => {
    const ups = up.appUpstreams("devnet", () => "unused", env({ APP_DEVNET_RPC_URLS: "https://a.test/x,https://b.test/y" }));
    expect(ups.map((u) => [u.url, u.primary, !!u.builtin])).toEqual([
      ["https://a.test/x", true, false],
      ["https://b.test/y", false, false],
      [PUB, false, true],
    ]);
    expect(ups.every((u) => !("Origin" in u.headers))).toBe(true);
  });

  it("appUpstreams mainnet: unchanged without APP_MAINNET_RPC_URLS (legacy primary + MAINNET_RPC_FALLBACK_URLS)", () => {
    const ups = up.appUpstreams("mainnet", () => "https://legacy-mainnet.test/", env({ MAINNET_RPC_FALLBACK_URLS: "https://m2.test/" }));
    expect(ups.map((u) => u.url)).toEqual(["https://legacy-mainnet.test/", "https://m2.test/"]);
  });
});

describe("per-endpoint backoff honours Retry-After", () => {
  it("a 429 with Retry-After: 120 keeps that endpoint cooling past the 30 s default", async () => {
    let t = 1_000_000;
    const calls: string[] = [];
    const fetchImpl = (async (u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)) as { method: string; id: number };
      calls.push(`${u} ${b.method}`);
      if (u === PUB) return new Response("{}", { status: 429, headers: { "retry-after": "120" } });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const pool = new up.UpstreamPool({ fetchImpl, now: () => t });
    const ups = up.appUpstreams("devnet", () => "unused", env({}));
    const REQ = { jsonrpc: "2.0", id: 1, method: "getSlot", params: [] };
    await pool.post(ups, REQ, "devnet");
    expect(pool.isCooling(ups[0]!)).toBe(true);
    t += 60_000; // past the 30 s default, inside the 120 s Retry-After
    expect(pool.isCooling(ups[0]!)).toBe(true);
    t += 61_000;
    expect(pool.isCooling(ups[0]!)).toBe(false);
  });

  it("retryAfterMs reads seconds and HTTP dates; absent or junk is 0", () => {
    const h = (v?: string) => ({ headers: new Headers(v ? { "retry-after": v } : {}) });
    expect(up.retryAfterMs(h("5"), 0)).toBe(5_000);
    expect(up.retryAfterMs(h(new Date(70_000).toUTCString()), 10_000)).toBe(60_000);
    expect(up.retryAfterMs(h(), 0)).toBe(0);
    expect(up.retryAfterMs(h("soon"), 0)).toBe(0);
  });
});
