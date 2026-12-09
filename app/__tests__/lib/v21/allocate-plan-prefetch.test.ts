// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  ALLOCATE_PLAN_TTL_MS,
  __resetAllocatePlans,
  allocatePrefixForOrder,
  planAllocatePrefix,
  prefetchAllocatePlan,
} from "@/lib/v21/allocate-prefix";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { registryBytes, vaultLpStateBytes } from "./fixtures";

const k = () => Keypair.generate().publicKey;
const PROG = k();
const MARKET = k();
const CRANKER = k();
const LP = k();

beforeEach(() => {
  __resetAllocatePlans();
  __setDevnetV21ForTest(true);
  __setDevnetV22ForTest(false);
});
afterEach(() => {
  __resetAllocatePlans();
  __setDevnetV21ForTest(null);
  __setDevnetV22ForTest(null);
});

function fakeConn() {
  const infos = [
    { owner: PROG, data: Buffer.from(registryBytes({ bound: true, domain: 0 })) },
    { owner: PROG, data: Buffer.from(vaultLpStateBytes(LP.toBytes())) },
  ];
  const getMultipleAccountsInfo = vi.fn(async () => infos);
  const getAccountInfo = vi.fn();
  return { conn: { getAccountInfo, getMultipleAccountsInfo } as never, reads: () => getMultipleAccountsInfo.mock.calls.length + getAccountInfo.mock.calls.length };
}
const okSim = () => vi.fn(async (_ixs: TransactionInstruction[]) => ({ err: null as unknown, rpcFailed: false }));
const base = { programId: PROG, market: MARKET, cranker: CRANKER };
const open = { ...base, beforeQ: 0n, signedSizeQ: 5n };
const sig = (ixs: TransactionInstruction[]) => ixs.map((i) => ({ d: Buffer.from(i.data).toString("hex"), k: i.keys.map((m) => `${m.pubkey.toBase58()}${m.isSigner ? "s" : ""}${m.isWritable ? "w" : ""}`) }));
async function direct() {
  const f = fakeConn();
  return planAllocatePrefix({ connection: f.conn, simulate: okSim() }, open);
}

describe("prefetchAllocatePlan / allocatePrefixForOrder (J10 r2)", () => {
  it("1. flag off: prefetch does nothing; the order returns [] with no RPC", async () => {
    __setDevnetV21ForTest(false);
    const f = fakeConn();
    const sim = okSim();
    prefetchAllocatePlan({ connection: f.conn, simulate: sim }, base, () => 0);
    await Promise.resolve();
    expect(await allocatePrefixForOrder({ connection: f.conn, simulate: sim }, open, () => 0)).toEqual([]);
    expect(f.reads()).toBe(0);
    expect(sim).not.toHaveBeenCalled();
  });

  it("2. close / reduce: [] with no RPC or simulate, and the prefetched plan is not consumed", async () => {
    const f = fakeConn();
    const sim = okSim();
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    const reads = f.reads();
    expect(await allocatePrefixForOrder(deps, { ...base, beforeQ: 5n, signedSizeQ: -5n }, () => 1)).toEqual([]);
    expect(await allocatePrefixForOrder(deps, { ...base, beforeQ: 10n, signedSizeQ: -4n }, () => 1)).toEqual([]);
    expect(f.reads()).toBe(reads);
    expect(sim).toHaveBeenCalledTimes(1);
    // a following open still uses the prefetched plan
    const ixs = await allocatePrefixForOrder(deps, open, () => 1);
    expect(ixs).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(1);
    expect(f.reads()).toBe(reads);
  });

  it("3. open within TTL: the prefetched plan equals a direct plan, with no new reads or simulations", async () => {
    const f = fakeConn();
    const sim = okSim();
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 1000);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    const reads = f.reads();
    const got = await allocatePrefixForOrder(deps, open, () => 1000 + ALLOCATE_PLAN_TTL_MS);
    expect(got).toHaveLength(1);
    expect(sig(got)).toEqual(sig(await direct()));
    expect(f.reads()).toBe(reads);
    expect(sim).toHaveBeenCalledTimes(1);
  });

  it("4. an in-flight prefetch is awaited, not re-planned", async () => {
    const f = fakeConn();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const sim = vi.fn(async (_ixs: TransactionInstruction[]) => { await gate; return { err: null as unknown, rpcFailed: false }; });
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    const pending = allocatePrefixForOrder(deps, open, () => 5);
    await new Promise((r) => setTimeout(r, 5));
    release();
    const got = await pending;
    expect(got).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(1);
    expect(f.reads()).toBe(1);
  });

  it("5. stale (now > at + TTL): plans afresh", async () => {
    const f = fakeConn();
    const sim = okSim();
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 1000);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    const got = await allocatePrefixForOrder(deps, open, () => 1000 + ALLOCATE_PLAN_TTL_MS + 1);
    expect(got).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(2);
    expect(f.reads()).toBe(2);
  });

  it("6. consumed once: the second open plans afresh", async () => {
    const f = fakeConn();
    const sim = okSim();
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    await allocatePrefixForOrder(deps, open, () => 1);
    expect(sim).toHaveBeenCalledTimes(1);
    const second = await allocatePrefixForOrder(deps, open, () => 2);
    expect(second).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(2);
    expect(f.reads()).toBe(2);
  });

  it("7. a prefetched [] plan (simulate refused) is reused within TTL: no re-plan", async () => {
    const f = fakeConn();
    const sim = vi.fn(async (_ixs: TransactionInstruction[]) => ({ err: null as unknown, rpcFailed: true }));
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(await allocatePrefixForOrder(deps, open, () => 1)).toEqual([]);
    expect(sim).toHaveBeenCalledTimes(1);
    expect(f.reads()).toBe(1);
  });

  it("8. a 103 refused (Custom 100) in the plan's own simulation gives no prefix", async () => {
    const f = fakeConn();
    const sim = vi.fn(async (_ixs: TransactionInstruction[]) => ({ err: { InstructionError: [0, { Custom: 100 }] } as unknown, rpcFailed: false }));
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    expect(await allocatePrefixForOrder(deps, open, () => 1)).toEqual([]);
    // and with no prefetch at all, the same semantics
    __resetAllocatePlans();
    expect(await allocatePrefixForOrder(deps, open, () => 1)).toEqual([]);
  });

  it("9. a different cranker or market does not use the prefetch", async () => {
    const f = fakeConn();
    const sim = okSim();
    const deps = { connection: f.conn, simulate: sim };
    prefetchAllocatePlan(deps, base, () => 0);
    await vi.waitFor(() => expect(sim).toHaveBeenCalledTimes(1));
    const otherCranker: PublicKey = k();
    const a = await allocatePrefixForOrder(deps, { ...open, cranker: otherCranker }, () => 1);
    expect(a).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(2);
    const b = await allocatePrefixForOrder(deps, { ...open, market: k() }, () => 1);
    expect(b).toHaveLength(1);
    expect(sim).toHaveBeenCalledTimes(3);
    expect(f.reads()).toBe(3);
  });
});
