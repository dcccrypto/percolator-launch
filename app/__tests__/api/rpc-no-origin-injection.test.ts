// @vitest-environment node
/**
 * v22dev item 17: the app's RPC proxy and server connection never send an Origin (or other impersonating) header
 * upstream (they used to send `Origin: https://trade.padre.gg` to pass a third party's origin gate), and the upstream is
 * the app's own env: APP_*_RPC_URL (an app-only key) before the older shared *_RPC_URL names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { CLUSTER_GENESIS } from "@/lib/rpc-upstreams";
import { appRpcOverride } from "@/lib/app-rpc-url";

const APP_URL = "https://app-only.rpc.test/?api-key=APPKEY";
const LEGACY = "https://legacy-shared.rpc.test/?api-key=SHAREDKEY";
const FB = "https://rpc.fallback-one.test/x";
const realFetch = global.fetch;
let calls: { url: string; headers: Record<string, string> }[];

const headersOf = (init?: RequestInit): Record<string, string> => {
  const out: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => (out[k.toLowerCase()] = v));
  return out;
};

beforeEach(() => {
  calls = [];
  global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: headersOf(init) });
    const { method, id } = JSON.parse(String(init?.body)) as { method: string; id: unknown };
    const result = method === "getGenesisHash" ? CLUSTER_GENESIS.devnet : 77;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function setEnv(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const k of ["APP_DEVNET_RPC_URL", "APP_MAINNET_RPC_URL", "DEVNET_RPC_URL", "MAINNET_RPC_URL", "DEVNET_RPC_FALLBACK_URLS"]) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined) vi.stubEnv(k, v);
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
  vi.stubEnv("RPC_COALESCE_ACCOUNT_INFO", "0");
}

describe("appRpcOverride", () => {
  it("APP_* first, then the older shared names, else null", () => {
    expect(appRpcOverride("devnet", { APP_DEVNET_RPC_URL: APP_URL, DEVNET_RPC_URL: LEGACY })).toBe(APP_URL);
    expect(appRpcOverride("devnet", { DEVNET_RPC_URL: LEGACY })).toBe(LEGACY);
    expect(appRpcOverride("mainnet", { APP_MAINNET_RPC_URL: APP_URL, MAINNET_RPC_URL: LEGACY, APP_DEVNET_RPC_URL: "https://wrong" })).toBe(APP_URL);
    expect(appRpcOverride("devnet", {})).toBeNull();
    // APP_* must be https; a bad value falls through to the next source.
    expect(appRpcOverride("devnet", { APP_DEVNET_RPC_URL: "http://plain.test", DEVNET_RPC_URL: LEGACY })).toBe(LEGACY);
    expect(appRpcOverride("devnet", { APP_DEVNET_RPC_URL: "  " })).toBeNull();
  });
});

describe("/api/rpc never impersonates an Origin upstream", () => {
  const req = (body: unknown) =>
    new NextRequest("http://localhost/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" },
      body: JSON.stringify(body),
    });

  it("uses APP_DEVNET_RPC_URL over DEVNET_RPC_URL and sends no Origin, even with the old RPC_UPSTREAM_ORIGIN set", async () => {
    setEnv({ APP_DEVNET_RPC_URL: APP_URL, DEVNET_RPC_URL: LEGACY, DEVNET_RPC_FALLBACK_URLS: FB, RPC_UPSTREAM_ORIGIN: "https://trade.padre.gg" });
    const { POST } = await import("../../app/api/rpc/route");
    const res = await POST(req({ jsonrpc: "2.0", id: 3, method: "getSlot", params: [] }));
    expect(res.status).toBe(200);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].url).toBe(APP_URL);
    for (const c of calls) {
      expect(c.url).not.toBe(LEGACY);
      expect(c.headers.origin).toBeUndefined();
      expect(c.headers.referer).toBeUndefined();
    }
  });

  it("NEGATIVE CONTROL: with only the older DEVNET_RPC_URL, that one is used (still no Origin)", async () => {
    setEnv({ DEVNET_RPC_URL: LEGACY, DEVNET_RPC_FALLBACK_URLS: FB });
    const { POST } = await import("../../app/api/rpc/route");
    await POST(req({ jsonrpc: "2.0", id: 4, method: "getSlot", params: [] }));
    expect(calls[0].url).toBe(LEGACY);
    expect(calls.every((c) => c.headers.origin === undefined)).toBe(true);
  });
});

describe("getServerConnection never sends an Origin", () => {
  it("APP_DEVNET_RPC_URL wins; no Origin on any request", async () => {
    setEnv({ APP_DEVNET_RPC_URL: APP_URL, DEVNET_RPC_URL: LEGACY, DEVNET_RPC_FALLBACK_URLS: FB, RPC_UPSTREAM_ORIGIN: "https://trade.padre.gg" });
    const c = (await import("@/lib/server-rpc")).getServerConnection();
    expect(c.rpcEndpoint).toBe(APP_URL);
    expect(await c.getSlot()).toBe(77);
    expect(calls[0].url).toBe(APP_URL);
    expect(calls.every((x) => x.headers.origin === undefined)).toBe(true);
  });
});

describe("source: no padre Origin anywhere in the app's RPC paths", () => {
  const APP = join(__dirname, "..", "..");
  it.each(["app/api/rpc/route.ts", "lib/server-rpc.ts", "lib/rpc-upstreams.ts", "lib/app-rpc-url.ts"])("%s", (f) => {
    const s = readFileSync(join(APP, f), "utf8");
    expect(s).not.toMatch(/RPC_UPSTREAM_ORIGIN/);
    expect(s).not.toMatch(/Origin:\s*origin|\{\s*Origin\s*:/);
    expect(s.replace(/^\s*(\*|\/\/).*$/gm, "")).not.toMatch(/trade\.padre\.gg/); // comments may name the removed hack
  });
});
