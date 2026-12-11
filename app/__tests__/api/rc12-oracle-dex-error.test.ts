// @vitest-environment node
/** RC12 (council r3 #2, creator PoC Z3): Jupiter prices the token, DexScreener 500s: never answer or cache "no pool / admin". */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";

const cache = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/bounded-ttl-cache", () => ({ BoundedTtlCache: class { get(k: string) { return cache.get(k); } set(k: string, v: unknown) { cache.set(k, v); } } }));
const jup = vi.hoisted(() => ({ price: vi.fn() }));
vi.mock("@/lib/jupiter-price", () => ({ fetchJupiterUsdPrice: jup.price }));
vi.mock("@/lib/dex-pool-owner", async (orig) => ({ ...(await orig<typeof import("@/lib/dex-pool-owner")>()), classifyPoolsByOwner: vi.fn() }));
import { GET } from "@/app/api/oracle/resolve/[ca]/route";

const b = new Uint8Array(32); b[0] = 7; b[31] = 1;
const MINT = new PublicKey(b).toBase58();
const call = () => GET(new NextRequest(`http://localhost/api/oracle/resolve/${MINT}`), { params: Promise.resolve({ ca: MINT }) });

describe("oracle resolve with a failed pool source (RC12)", () => {
  beforeEach(() => { cache.get.mockReturnValue(undefined); cache.set.mockReset(); jup.price.mockReset(); });
  afterEach(() => vi.unstubAllGlobals());

  it("Jupiter ok + DexScreener 500 -> 503 no-store, nothing cached", async () => {
    jup.price.mockResolvedValue(1.25);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(cache.set).not.toHaveBeenCalled();
  });
  it("Jupiter ok + DexScreener network error -> 503, nothing cached", async () => {
    jup.price.mockResolvedValue(1.25);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("socket hang up"); }));
    const r = await call();
    expect(r.status).toBe(503);
    expect(cache.set).not.toHaveBeenCalled();
  });
  it("NEGATIVE CONTROL: DexScreener answered with no pairs and Jupiter priced it -> 200 admin, cached", async () => {
    jup.price.mockResolvedValue(1.25);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ pairs: [] }), { status: 200 })));
    const r = await call();
    expect(r.status).toBe(200);
    expect((await r.json()).oracleMode).toBe("admin");
    expect(cache.set).toHaveBeenCalled();
  });
});
