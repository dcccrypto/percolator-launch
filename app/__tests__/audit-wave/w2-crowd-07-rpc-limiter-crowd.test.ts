// @vitest-environment node
// aw2-app-crowd-1225-07: without Redis the /api/rpc limiter held 500 addresses and refused every further one. The route now holds a launch-day crowd;
// a full map still refuses a new address (upstash-rate-limit-memory.test.ts), it is only no longer full.
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

describe("/api/rpc with a crowd and no Redis", () => {
  it("the 701st address in ten seconds is served, and a flood from one address is still refused", async () => {
    vi.resetModules();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.DEVNET_RPC_URL = "https://primary.devnet.test";
    process.env.DEVNET_RPC_FALLBACK_URLS = "";
    delete process.env.RPC_RATE_LIMIT_PER_WINDOW;
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(new up.UpstreamPool({ fetchImpl: async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }) }));
    const { POST } = await import("@/app/api/rpc/route");
    const call = (ip: string) => POST(new NextRequest("https://devnet.percolator.trade/api/rpc", {
      method: "POST", headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }),
    }));
    for (let i = 0; i < 700; i++) expect((await call(`10.1.${i >> 8}.${i & 255}`)).status).toBe(200);
    expect((await call("192.0.2.77")).status).toBe(200);
    let last = 200;
    for (let i = 0; i < 601; i++) last = (await call("192.0.2.88")).status;
    expect(last).toBe(429);
  });
});
