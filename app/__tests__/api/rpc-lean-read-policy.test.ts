// @vitest-environment node
/**
 * Lean-only read policy of /api/rpc (hosted-devnet): a listed companion-program scan / config account is cached longer and, when every upstream fails,
 * answered with the last good answer. Core (portfolios) and every deployment without the env lists keep the old behaviour. All hosts are fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CLUSTER_GENESIS } from "@/lib/rpc-upstreams";

const ID = (c: string) => c.repeat(44).slice(0, 44);
const SLOW = ID("B"), CORE = ID("A"), CFG = ID("C");
let up: (method: string) => { status: number; result?: unknown };
let calls: string[];
const realFetch = global.fetch;
async function route(env: Record<string, string>) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); vi.stubEnv("RPC_COALESCE_ACCOUNT_INFO", "0");
  vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", "lean"); vi.stubEnv("LEAN_PROGRAM_IDS", `${CORE},${SLOW}`);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return (await import("../../app/api/rpc/route")).POST;
}
const gpa = (program: string, n = 1) => new NextRequest("http://localhost/api/rpc", { method: "POST", headers: { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" }, body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "getProgramAccounts", params: [program, { encoding: "base64", filters: [{ dataSize: 352 }] }] }) });
const acct = (a: string) => new NextRequest("http://localhost/api/rpc", { method: "POST", headers: { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "getAccountInfo", params: [a, { encoding: "base64" }] }) });
beforeEach(() => {
  calls = []; up = () => ({ status: 200, result: [{ pubkey: "x", account: { data: ["", "base64"] } }] });
  global.fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as { method: string; id: unknown };
    calls.push(b.method);
    if (b.method === "getGenesisHash") return { status: 200, json: async () => ({ jsonrpc: "2.0", id: b.id, result: CLUSTER_GENESIS.devnet }) } as unknown as Response;
    const r = up(b.method);
    return { status: r.status, headers: new Headers(), json: async () => (r.status === 200 ? { jsonrpc: "2.0", id: b.id, result: r.result } : {}) } as unknown as Response;
  }) as typeof fetch;
  for (const m of ["log", "warn", "error", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { global.fetch = realFetch; vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const upstreamScans = () => calls.filter((m) => m === "getProgramAccounts").length;

describe("/api/rpc Lean read policy", () => {
  it("a listed program scan is answered from cache on the second call and, when every upstream then fails, from the last good answer", async () => {
    const POST = await route({ LEAN_GPA_SLOW_PROGRAMS: SLOW });
    expect((await (await POST(gpa(SLOW, 1))).json()).result).toHaveLength(1);
    expect((await (await POST(gpa(SLOW, 2))).json()).id).toBe(2);
    expect(upstreamScans()).toBe(1);
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 120_000); // past the 15 s cache, inside the 10 min stale window
    up = () => ({ status: 429 });
    const res = await (await POST(gpa(SLOW, 3))).json();
    vi.useRealTimers();
    expect(res.id).toBe(3); expect(res.result).toHaveLength(1); expect(res.error).toBeUndefined();
    expect(upstreamScans()).toBeGreaterThan(1); // it did try the upstream first
  });
  it("past the stale window the failure is shown as before", async () => {
    const POST = await route({ LEAN_GPA_SLOW_PROGRAMS: SLOW, LEAN_STALE_IF_ERROR_MS: "60000" });
    await POST(gpa(SLOW, 1));
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 120_000);
    up = () => ({ status: 429 });
    const res = await POST(gpa(SLOW, 2)); vi.useRealTimers();
    expect(res.status === 200 ? (await res.json()).error : true).toBeTruthy();
  });
  it("Core (not listed) keeps the 1.5 s cache and never a stale answer; an empty scan is not kept", async () => {
    const POST = await route({ LEAN_GPA_SLOW_PROGRAMS: SLOW });
    await POST(gpa(CORE, 1));
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 5_000);
    up = () => ({ status: 429 });
    const res = await POST(gpa(CORE, 2)); vi.useRealTimers();
    expect(res.status === 200 ? (await res.json()).error : true).toBeTruthy();
    up = () => ({ status: 200, result: [] });
    const POST2 = await route({ LEAN_GPA_SLOW_PROGRAMS: SLOW });
    await POST2(gpa(SLOW, 1)); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 10_000);
    up = () => ({ status: 429 });
    const r2 = await POST2(gpa(SLOW, 2)); vi.useRealTimers();
    expect(r2.status === 200 ? (await r2.json()).error : true).toBeTruthy();
  });
  it("a listed config account is cached 60 s; an unlisted account is not", async () => {
    const POST = await route({ LEAN_STATIC_ACCOUNTS: CFG });
    up = () => ({ status: 200, result: { context: { slot: 1 }, value: { data: ["", "base64"], lamports: 1, owner: CORE, executable: false, rentEpoch: 0 } } });
    const n = () => calls.filter((m) => m === "getAccountInfo").length;
    await POST(acct(CFG)); expect(n()).toBe(1);
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 30_000);
    await POST(acct(CFG)); expect(n()).toBe(1);               // listed: 30 s later still the cached answer
    await POST(acct(ID("D"))); expect(n()).toBe(2);
    vi.setSystemTime(Date.now() + 5_000);
    await POST(acct(ID("D"))); expect(n()).toBe(3);           // unlisted: the 1 s cache is long gone, asked again
    vi.setSystemTime(Date.now() + 40_000);
    await POST(acct(CFG)); expect(n()).toBe(4);               // listed, 75 s after the first read: expired
    vi.useRealTimers();
  });
  it("with the env lists unset nothing is cached long and nothing is served stale (every non-Lean deployment)", async () => {
    const POST = await route({});
    await POST(gpa(SLOW, 1));
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 5_000);
    up = () => ({ status: 429 });
    const res = await POST(gpa(SLOW, 2)); vi.useRealTimers();
    expect(res.status === 200 ? (await res.json()).error : true).toBeTruthy();
  });
});
