// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ALLOCATE_CANDIDATE_TTL_MS,
  __resetAllocateCandidateReads,
  allocatePrefixCandidate,
  planAllocatePrefix,
  prewarmAllocateCandidate,
} from "@/lib/v21/allocate-prefix";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { levGuardPda, resetLevGuardCache } from "@/lib/v22/lev-guard";
import { registryBytes, vaultLpStateBytes } from "./fixtures";

const k = () => Keypair.generate().publicKey;
const PROG = k();
const MARKET = k();
const CRANKER = k();
const LP = k();

beforeEach(() => {
  __resetAllocateCandidateReads();
  resetLevGuardCache();
});
afterEach(() => {
  __setDevnetV21ForTest(null);
  __setDevnetV22ForTest(null);
  __resetAllocateCandidateReads();
  resetLevGuardCache();
});

function conn(over: { bound?: boolean; foreignOwner?: boolean; guard?: boolean } = {}) {
  const owner = over.foreignOwner ? k() : PROG;
  const infos = [
    { owner, data: Buffer.from(registryBytes({ bound: over.bound ?? true, domain: 0 })) },
    { owner, data: Buffer.from(vaultLpStateBytes(LP.toBytes())) },
  ];
  return {
    getAccountInfo: vi.fn(async (pk: PublicKey) =>
      over.guard && pk.equals(levGuardPda(PROG, MARKET)) ? { owner: PROG, data: Buffer.alloc(16), lamports: 1, executable: false } : null,
    ),
    getMultipleAccountsInfo: vi.fn(async () => infos),
  };
}
const P = { programId: PROG, market: MARKET, cranker: CRANKER };
const cand = (c: unknown, over: { beforeQ?: bigint | null; signedSizeQ?: bigint } = {}, now?: () => number) =>
  allocatePrefixCandidate({ connection: c as never }, { ...P, beforeQ: over.beforeQ ?? 0n, signedSizeQ: over.signedSizeQ ?? 5n }, now);
const tags = (ixs: { data: Uint8Array }[]) => ixs.map((i) => i.data[0]);

describe("allocatePrefixCandidate gating", () => {
  it("flag off: [] and no RPC", async () => {
    __setDevnetV21ForTest(false);
    const c = conn({ guard: true });
    expect(await cand(c)).toEqual([]);
    expect(c.getMultipleAccountsInfo).not.toHaveBeenCalled();
    expect(c.getAccountInfo).not.toHaveBeenCalled();
  });
  it("close / reduce: [] and no RPC", async () => {
    __setDevnetV21ForTest(true);
    const c = conn();
    expect(await cand(c, { beforeQ: 10n, signedSizeQ: -10n })).toEqual([]);
    expect(await cand(c, { beforeQ: 10n, signedSizeQ: -4n })).toEqual([]);
    expect(c.getMultipleAccountsInfo).not.toHaveBeenCalled();
  });
  it("bound, v22 off: [103] with the same keys planAllocatePrefix builds", async () => {
    __setDevnetV21ForTest(true);
    __setDevnetV22ForTest(false);
    const ixs = await cand(conn({ guard: true }));
    expect(tags(ixs)).toEqual([103]);
    const planned = await planAllocatePrefix(
      { connection: conn() as never, simulate: async () => ({ err: null, rpcFailed: false }) },
      { ...P, beforeQ: 0n, signedSizeQ: 5n },
    );
    expect(ixs[0].keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable])).toEqual(
      planned[0].keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable]),
    );
    expect(Array.from(ixs[0].data)).toEqual(Array.from(planned[0].data));
  });
  it("v22 on + guard: [poke, 103], poke first, no simulation involved", async () => {
    __setDevnetV21ForTest(true);
    __setDevnetV22ForTest(true);
    const ixs = await cand(conn({ guard: true }));
    expect(tags(ixs)).toEqual([124, 103]);
    expect(Array.from(ixs[0].data)).toEqual([124, 4]);
    expect(cand.length).toBeLessThanOrEqual(3); // no simulate parameter exists
  });
  it("v22 on, guard absent: [103]", async () => {
    __setDevnetV21ForTest(true);
    __setDevnetV22ForTest(true);
    expect(tags(await cand(conn({ guard: false })))).toEqual([103]);
  });
  it("unbound or wrong owner: []", async () => {
    __setDevnetV21ForTest(true);
    expect(await cand(conn({ bound: false }))).toEqual([]);
    __resetAllocateCandidateReads();
    expect(await cand(conn({ foreignOwner: true }))).toEqual([]);
  });
  it("RPC throws: [] and never throws", async () => {
    __setDevnetV21ForTest(true);
    const c = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn(async () => { throw new Error("rpc"); }) };
    await expect(cand(c)).resolves.toEqual([]);
  });
});

describe("candidate read memo", () => {
  it("two calls within TTL do one read; after TTL+1 ms a second read", async () => {
    __setDevnetV21ForTest(true);
    const c = conn();
    let t = 1_000;
    await cand(c, {}, () => t);
    t += ALLOCATE_CANDIDATE_TTL_MS;
    await cand(c, {}, () => t);
    expect(c.getMultipleAccountsInfo).toHaveBeenCalledTimes(1);
    t += 1;
    await cand(c, {}, () => t);
    expect(c.getMultipleAccountsInfo).toHaveBeenCalledTimes(2);
  });
  it("a failed read is not memoised", async () => {
    __setDevnetV21ForTest(true);
    const good = conn();
    const c = {
      getAccountInfo: vi.fn(),
      getMultipleAccountsInfo: vi.fn()
        .mockRejectedValueOnce(new Error("rpc"))
        .mockImplementation(good.getMultipleAccountsInfo),
    };
    expect(await cand(c, {}, () => 5)).toEqual([]);
    await Promise.resolve();
    expect(tags(await cand(c, {}, () => 5))).toEqual([103]);
    expect(c.getMultipleAccountsInfo).toHaveBeenCalledTimes(2);
  });
  it("prewarm then candidate: one read total", async () => {
    __setDevnetV21ForTest(true);
    const c = conn();
    prewarmAllocateCandidate({ connection: c as never }, P, () => 5);
    expect(tags(await cand(c, {}, () => 5))).toEqual([103]);
    expect(c.getMultipleAccountsInfo).toHaveBeenCalledTimes(1);
  });
  it("prewarm with the flag off does nothing", async () => {
    __setDevnetV21ForTest(false);
    const c = conn();
    prewarmAllocateCandidate({ connection: c as never }, P, () => 5);
    expect(c.getMultipleAccountsInfo).not.toHaveBeenCalled();
  });
});
