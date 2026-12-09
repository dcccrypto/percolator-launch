// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * J10 r2: the verify read must be its own upstream trip on the REAL stack:
 *   web3.js Connection -> lib/batchRpc.ts -> (fetch) -> app/api/rpc/route.ts POST -> fake chain.
 * Only the network edge is faked: globalThis.fetch is a router installed BEFORE web3.js is imported (web3.js captures
 * globalThis.fetch at module load). Requests to http://localhost/api/rpc go into the real route handler; everything else is the
 * route's upstream call and is answered by a fake chain that numbers each getMultipleAccounts answer (slot 99+n, byte 0x11*n).
 */
const RPC = "http://localhost/api/rpc";
const FRESH = "x-percolator-fresh-read";
const realFetch = globalThis.fetch;

type Seen = { url: string; body: unknown; headers: Headers };
let chainCalls = 0; // upstream getMultipleAccounts count
let seen: Seen[] = []; // requests that reached the route boundary (post browser transport)
let postRoute: ((r: Request) => Promise<Response>) | null = null;

function b64(n: number, len = 8): string {
  return Buffer.alloc(len, n).toString("base64");
}

/** Call n: slot 99+n, byte 0x11*n. Call 1 is slow (80 ms) so it is still in flight when later reads start; later calls are fast. */
async function fakeChain(body: { id: unknown; method: string; params: unknown[] }): Promise<Response> {
  if (body.method !== "getMultipleAccounts") {
    return Response.json({ jsonrpc: "2.0", id: body.id, result: null });
  }
  const n = ++chainCalls;
  await new Promise((r) => setTimeout(r, n === 1 ? 80 : 10));
  const keys = body.params[0] as string[];
  const value = keys.map((_, i) => ({
    data: [b64(i === 0 ? 0x11 * n : 0x77), "base64"],
    executable: false,
    lamports: 1,
    owner: "11111111111111111111111111111111",
    rentEpoch: 0,
    space: 8,
  }));
  return Response.json({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 99 + n }, value } });
}

async function router(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const bodyStr = typeof init?.body === "string" ? init.body : "";
  if (url === RPC) {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    seen.push({ url, body: JSON.parse(bodyStr), headers });
    if (!headers.has("origin")) headers.set("origin", "https://api.percolatorlaunch.com");
    const { NextRequest } = await import("next/server");
    return postRoute!(new NextRequest(RPC, { method: "POST", headers, body: bodyStr }));
  }
  return fakeChain(JSON.parse(bodyStr));
}

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(cond()).toBe(true);
}

async function load() {
  vi.resetModules();
  globalThis.fetch = router as unknown as typeof fetch; // BEFORE web3.js is imported
  const web3 = await import("@solana/web3.js");
  const { createBatchRpc } = await import("@/lib/batchRpc");
  const { freshReadConnection } = await import("@/lib/fresh-read");
  const { readTradeSnapshot } = await import("@/lib/v22/trade-snapshot");
  const { POST } = await import("@/app/api/rpc/route");
  postRoute = POST as unknown as (r: Request) => Promise<Response>;
  const batch = createBatchRpc({ endpoint: RPC, batchWindowMs: 5 });
  const shared = new web3.Connection(RPC, { commitment: "confirmed", fetch: batch.batchFetch as unknown as typeof fetch, disableRetryOnRateLimit: true });
  const k = () => web3.Keypair.generate().publicKey;
  const keys = { programId: k(), market: k(), taker: k(), lp: k(), matcherCtx: k() };
  const opts = { withGuard: false } as const;
  return { batch, shared, fresh: freshReadConnection(shared), keys, opts, readTradeSnapshot };
}

beforeEach(() => {
  chainCalls = 0;
  seen = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("fresh read transport (real batchRpc + Connection + /api/rpc route)", () => {
  it("verify read on the fresh connection is its own upstream trip while the prefetch is in flight", async () => {
    const { shared, fresh, keys, opts, readTradeSnapshot } = await load();
    const prefetch = readTradeSnapshot(shared, keys, opts);
    await until(() => chainCalls === 1); // prefetch is on the chain, still in flight (call 1 takes 80 ms)
    const verify = await readTradeSnapshot(fresh, keys, opts);
    const pre = await prefetch;
    expect(chainCalls).toBe(2);
    expect(pre.slot).toBe(100n);
    expect(pre.market[0]).toBe(0x11);
    expect(verify.slot).toBe(101n);
    expect(verify.market[0]).toBe(0x22);
  });

  it("verify read after the prefetch settled, within the proxy's 1 s cache, still reaches the chain", async () => {
    const { shared, fresh, keys, opts, readTradeSnapshot } = await load();
    const pre = await readTradeSnapshot(shared, keys, opts);
    const verify = await readTradeSnapshot(fresh, keys, opts);
    expect(chainCalls).toBe(2);
    expect(pre.market[0]).toBe(0x11);
    expect(verify.slot).toBe(101n);
    expect(verify.market[0]).toBe(0x22);
  });

  it("control: both reads on the SHARED connection get the same response (the old behaviour is visible to this harness)", async () => {
    // in flight
    let h = await load();
    const p1 = h.readTradeSnapshot(h.shared, h.keys, h.opts);
    await until(() => chainCalls === 1);
    const v1 = await h.readTradeSnapshot(h.shared, h.keys, h.opts);
    const a = await p1;
    expect(chainCalls).toBe(1);
    expect(v1.slot).toBe(a.slot);
    expect(v1.market[0]).toBe(a.market[0]);

    // after settle, inside the proxy's 1 s cache
    chainCalls = 0;
    h = await load();
    const a2 = await h.readTradeSnapshot(h.shared, h.keys, h.opts);
    const v2 = await h.readTradeSnapshot(h.shared, h.keys, h.opts);
    expect(chainCalls).toBe(1);
    expect(v2.slot).toBe(a2.slot);
    expect(v2.market[0]).toBe(0x11);
  });

  it("route: fresh header twice = 2 upstream calls; no header = 1 (cache)", async () => {
    await load();
    const post = (fresh: boolean, id: number) => {
      const headers: Record<string, string> = { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" };
      if (fresh) headers[FRESH] = "1";
      return import("next/server").then(({ NextRequest }) =>
        postRoute!(new NextRequest(RPC, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method: "getMultipleAccounts", params: [["11111111111111111111111111111111"], { encoding: "base64" }] }) })),
      );
    };
    const f1 = await (await post(true, 1)).json();
    const f2 = await (await post(true, 2)).json();
    expect(chainCalls).toBe(2);
    expect([f1.result.context.slot, f2.result.context.slot]).toEqual([100, 101]);

    // fresh reads neither wrote nor read the cache: two plain reads = one more upstream call, both the same response
    const n1 = await (await post(false, 3)).json();
    const n2 = await (await post(false, 4)).json();
    expect(chainCalls).toBe(3);
    expect(n2.result.context.slot).toBe(n1.result.context.slot);
    expect(n1.result.context.slot).toBe(102);
  });

  it("route: a fresh request does not replace or delete another non-fresh in-flight entry", async () => {
    await load();
    const { NextRequest } = await import("next/server");
    const post = (fresh: boolean, id: number) => {
      const headers: Record<string, string> = { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" };
      if (fresh) headers[FRESH] = "1";
      return postRoute!(new NextRequest(RPC, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method: "getMultipleAccounts", params: [["11111111111111111111111111111111"], { encoding: "base64" }] }) }));
    };
    const A = post(false, 1);
    await until(() => chainCalls === 1); // A in flight (80 ms)
    const B = await (await post(true, 2)).json(); // fresh, finishes (10 ms) while A is still in flight
    expect(chainCalls).toBe(2);
    const C = post(false, 3); // must join A, not start a third trip
    const [a, c] = await Promise.all([A.then((r) => r.json()), C.then((r) => r.json())]);
    expect(chainCalls).toBe(2);
    expect(a.result.context.slot).toBe(100);
    expect(c.result.context.slot).toBe(100);
    expect(c.id).toBe(3);
    expect(B.result.context.slot).toBe(101);
  });

  it("batchFetch passes a fresh-header request straight through, unbatched (one single-object body)", async () => {
    const { batch } = await load();
    const body = JSON.stringify({ jsonrpc: "2.0", id: "x1", method: "getMultipleAccounts", params: [["11111111111111111111111111111111"], { encoding: "base64" }] });
    const res = await batch.batchFetch(RPC, { method: "POST", headers: { "content-type": "application/json", [FRESH]: "1" }, body });
    expect(seen).toHaveLength(1);
    expect(Array.isArray(seen[0].body)).toBe(false);
    expect(seen[0].body).toMatchObject({ id: "x1", method: "getMultipleAccounts" });
    expect(seen[0].headers.get(FRESH)).toBe("1");
    expect((await res.json()).id).toBe("x1");

    // contrast: without the header the same call is wrapped into a batch array (so the assertion above can fail)
    seen = [];
    await batch.batchFetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(seen).toHaveLength(1);
    expect(Array.isArray(seen[0].body)).toBe(true);
  });
});
