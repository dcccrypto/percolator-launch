// @vitest-environment node
/**
 * v22dev 10a (decision 8 Dec 04:51): the app's devnet RPC is KEYLESS by default and fails over in order.
 *
 *  - No env set: /api/rpc and getServerConnection use OnFinality's public devnet endpoint, then api.devnet.solana.com (last).
 *  - The keeper's Helius key (HELIUS_DEVNET_API_KEY / HELIUS_API_KEY) and a NEXT_PUBLIC_HELIUS_RPC_URL are NEVER an app devnet upstream.
 *  - APP_DEVNET_RPC_URLS (comma-separated, ordered) replaces the keyless list; the public devnet RPC is always appended last.
 *  - 429 / 5xx / timeout fall through to the next upstream in the same request; nothing identifying an upstream reaches the browser or
 *    a log line.
 * All hosts and keys below are fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CLUSTER_GENESIS } from "@/lib/rpc-upstreams";

const ONF = "https://solana-devnet.api.onfinality.io/public";
const PUB = "https://api.devnet.solana.com";
const KEEPER_KEY = "KEEPERHELIUSKEY-0000-1111-2222";
const PAID_A = "https://paid-a.rpc.test/PAIDTOKENAAAAAAAAAAAA1234";
const PAID_B = "https://paid-b.rpc.test/?api-key=PAIDKEYBBBBBBBBBB5678";
const SECRET_RE = /KEEPERHELIUS|PAIDTOKEN|PAIDKEY|paid-a|paid-b|helius|api-key/i;
const RPC_ENV_NAMES = [
  "APP_DEVNET_RPC_URLS",
  "APP_DEVNET_RPC_URL",
  "DEVNET_RPC_URL",
  "DEVNET_RPC_FALLBACK_URLS",
  "SOLANA_RPC_URL",
  "NEXT_PUBLIC_SOLANA_RPC_URL",
  "NEXT_PUBLIC_HELIUS_RPC_URL",
  "HELIUS_API_KEY",
  "HELIUS_DEVNET_API_KEY",
  "APP_MAINNET_RPC_URLS",
  "APP_MAINNET_RPC_URL",
  "MAINNET_RPC_URL",
  "MAINNET_RPC_FALLBACK_URLS",
];

type Reply = { status: number; json?: () => Promise<unknown>; headers?: Headers };
type Handler = (url: string, body: { method: string; id: unknown }) => Reply | Promise<Reply>;
let handler: Handler;
let calls: { url: string; method: string }[];
let logs: string[];
const realFetch = global.fetch;

const ok = (result: unknown, id: unknown = 1): Reply => ({ status: 200, json: async () => ({ jsonrpc: "2.0", id, result }) });
const r429 = (retryAfter?: string): Reply => ({ status: 429, json: async () => ({}), headers: new Headers(retryAfter ? { "retry-after": retryAfter } : {}) });
const r503: Reply = { status: 503, json: async () => ({}) };
/** Every host is on devnet (genesis probe) and answers getSlot with its own marker unless the test says otherwise. */
const healthy = (u: string, b: { method: string; id: unknown }): Reply => (b.method === "getGenesisHash" ? ok(CLUSTER_GENESIS.devnet, b.id) : ok(u === ONF ? 111 : u === PUB ? 222 : 333, b.id));

function setEnv(network: "devnet" | "mainnet", env: Record<string, string>) {
  vi.resetModules();
  for (const k of RPC_ENV_NAMES) delete process.env[k];
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", network);
  vi.stubEnv("RPC_COALESCE_ACCOUNT_INFO", "0");
}
async function route(env: Record<string, string> = {}, network: "devnet" | "mainnet" = "devnet") {
  setEnv(network, env);
  return (await import("../../app/api/rpc/route")).POST;
}
async function serverConn(env: Record<string, string> = {}) {
  setEnv("devnet", env);
  return (await import("@/lib/server-rpc")).getServerConnection("confirmed", { disableRetryOnRateLimit: true });
}
function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" },
    body: JSON.stringify(body),
  });
}
const SLOT = { jsonrpc: "2.0", id: 1, method: "getSlot", params: [] };
const slotCalls = () => calls.filter((c) => c.method === "getSlot").map((c) => c.url);

beforeEach(() => {
  calls = [];
  logs = [];
  handler = healthy;
  global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body)) as { method: string; id: unknown };
    calls.push({ url: u, method: body.method });
    return (await handler(u, body)) as unknown as Response;
  }) as typeof fetch;
  for (const m of ["log", "warn", "error", "info"] as const)
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x, Object.getOwnPropertyNames(x ?? {})))).join(" ")));
});
afterEach(() => {
  global.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("/api/rpc devnet: keyless by default", () => {
  it("NO env set: Solana's public devnet answers first (67 ms vs 290 ms measured 8 Dec), OnFinality is the hedge", async () => {
    const POST = await route();
    const res = await POST(req(SLOT));
    expect(res.status).toBe(200);
    expect((await res.json()).result).toBe(222);
    expect(slotCalls()).toEqual([PUB]);
  });

  it("the keeper's Helius key (and a NEXT_PUBLIC_HELIUS_RPC_URL) is never an app devnet upstream", async () => {
    const POST = await route({
      HELIUS_DEVNET_API_KEY: KEEPER_KEY,
      HELIUS_API_KEY: KEEPER_KEY,
      NEXT_PUBLIC_HELIUS_RPC_URL: `https://devnet.helius-rpc.com/?api-key=${KEEPER_KEY}`,
    });
    handler = (u, b) => (u === PUB ? r429() : healthy(u, b));
    const res = await POST(req(SLOT));
    expect((await res.json()).result).toBe(111);
    expect(calls.every((c) => c.url === ONF || c.url === PUB)).toBe(true);
    expect(calls.some((c) => c.url.includes(KEEPER_KEY) || /helius/i.test(c.url))).toBe(false);
  });

  it("public devnet 429 → OnFinality answers in the same request; public then cools (next call goes straight to OnFinality)", async () => {
    const POST = await route();
    handler = (u, b) => (u === PUB ? r429() : healthy(u, b));
    expect((await (await POST(req(SLOT))).json()).result).toBe(111);
    expect(slotCalls()).toEqual([PUB, ONF]);
    calls = [];
    // Different params: the proxy's 2 s response cache must not answer this one.
    expect((await (await POST(req({ ...SLOT, params: [{ commitment: "finalized" }] }))).json()).result).toBe(111);
    expect(slotCalls()).toEqual([ONF]);
  });

  it("public devnet 5xx and timeout fall through to OnFinality", async () => {
    let POST = await route();
    handler = (u, b) => (u === PUB ? r503 : healthy(u, b));
    expect((await (await POST(req(SLOT))).json()).result).toBe(111);

    POST = await route();
    calls = [];
    handler = (u, b) => {
      if (u === PUB) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return healthy(u, b);
    };
    expect((await (await POST(req(SLOT))).json()).result).toBe(111);
    expect(slotCalls()).toEqual([PUB, ONF]);
  });

  it("every keyless upstream rate-limited: HTTP 429 with a calm JSON-RPC error and no upstream detail", async () => {
    const POST = await route();
    handler = () => r429();
    const res = await POST(req(SLOT));
    expect(res.status).toBe(429);
    const text = await res.text();
    expect(text).toContain("-32429");
    expect(text).not.toMatch(/onfinality|api\.devnet/i);
  });
});

describe("/api/rpc devnet: APP_DEVNET_RPC_URLS (ordered, config-only later keys)", () => {
  it("is used in order and the public devnet RPC is appended LAST (and moved last if listed earlier)", async () => {
    const POST = await route({ APP_DEVNET_RPC_URLS: `${PUB}, ${PAID_A} ,${PAID_B}` });
    // Both keyed upstreams are on devnet (genesis OK) but rate-limited for getSlot.
    handler = (u, b) => ((u === PAID_A || u === PAID_B) && b.method === "getSlot" ? r429() : healthy(u, b));
    const res = await POST(req(SLOT));
    expect((await res.json()).result).toBe(222);
    expect(slotCalls()).toEqual([PAID_A, PAID_B, PUB]);
    expect(calls.some((c) => c.url === ONF)).toBe(false); // the keyless default is replaced, not merged
  });

  it("rate refusals do not use up the attempt budget: 4 rate-limited keyed upstreams still reach the public fallback", async () => {
    const urls = [1, 2, 3, 4].map((i) => `https://k${i}.rpc.test/PAIDTOKEN${i}AAAAAAAAAAAAAA`);
    const POST = await route({ APP_DEVNET_RPC_URLS: urls.join(",") });
    handler = (u, b) => (u === PUB ? healthy(u, b) : b.method === "getGenesisHash" ? ok(CLUSTER_GENESIS.devnet, b.id) : r429());
    const res = await POST(req(SLOT));
    expect(res.status).toBe(200);
    expect((await res.json()).result).toBe(222);
  });

  it("a keyed upstream's URL, host and key never reach the response or a log line, even when all fail", async () => {
    const POST = await route({ APP_DEVNET_RPC_URLS: `${PAID_A},${PAID_B}` });
    handler = () => r503;
    const res = await POST(req(SLOT));
    const text = await res.text();
    expect(`${text} ${JSON.stringify([...res.headers.entries()])} ${logs.join("\n")}`).not.toMatch(SECRET_RE);
  });

  it("http:// entries are dropped (https only); an all-invalid list falls back to the keyless default", async () => {
    const POST = await route({ APP_DEVNET_RPC_URLS: "http://insecure.test/rpc, not a url" });
    await POST(req(SLOT));
    expect(slotCalls()).toEqual([PUB]);
  });
});

describe("/api/rpc mainnet", () => {
  it("APP_MAINNET_RPC_URLS is honoured in order (config only); no devnet keyless endpoint is used on mainnet", async () => {
    const POST = await route({ APP_MAINNET_RPC_URLS: `${PAID_A},${PAID_B}` }, "mainnet");
    handler = (u, b) => (u === PAID_A ? r429() : b.method === "getGenesisHash" ? ok(CLUSTER_GENESIS.mainnet, b.id) : ok(444, b.id));
    const res = await POST(req(SLOT));
    expect((await res.json()).result).toBe(444);
    expect(slotCalls()).toEqual([PAID_A, PAID_B]);
    expect(calls.some((c) => c.url === ONF || c.url === PUB)).toBe(false);
  });
});

describe("getServerConnection devnet", () => {
  it("NO env set: public devnet first, then OnFinality on 429; never the keeper's Helius key", async () => {
    const c = await serverConn({ HELIUS_DEVNET_API_KEY: KEEPER_KEY, HELIUS_API_KEY: KEEPER_KEY });
    handler = (u, b) => (u === PUB ? r429() : healthy(u, b));
    expect(await c.getSlot()).toBe(111);
    expect(slotCalls()).toEqual([PUB, ONF]);
    expect(calls.some((c) => c.url.includes(KEEPER_KEY))).toBe(false);
  });

  it("keyless default: the primary is public devnet and subscriptions use the public devnet WS", async () => {
    const c = await serverConn();
    expect(c.rpcEndpoint).toBe(PUB);
    expect((c as unknown as { _rpcWsEndpoint: string })._rpcWsEndpoint).toBe("wss://api.devnet.solana.com");
  });

  it("APP_DEVNET_RPC_URLS: same order as the proxy, public last", async () => {
    const c = await serverConn({ APP_DEVNET_RPC_URLS: PAID_A });
    handler = (u, b) => (u === PAID_A ? r503 : healthy(u, b));
    expect(await c.getSlot()).toBe(222);
    expect(slotCalls()).toEqual([PAID_A, PUB]);
  });
});
