// @vitest-environment node
/**
 * v2.2 in-transaction OPEN gate, app side: pin decode, tail order (collateral-quoted vs WSOL-quoted), no tail without an active pin
 * (byte-identical instruction), tail BEFORE the LevGuard, the parallel fetch with the guard check, the cache, and the 162 / 163 copy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { resolveUserMessage } from "@/lib/limits/user-message";
import { humanizeError } from "@/lib/errorMessages";
import { levGuardExists, levGuardPda, resetLevGuardCache, withLevGuardTail } from "@/lib/v22/lev-guard";
import { SPOT_GATE_COPY } from "@/lib/v22/lev-guard-copy";
import {
  PYTH_SOL_USD_PUSH_FEED,
  SPOT_PIN_MISS_TTL_MS,
  WSOL_MINT,
  depthSourcePda,
  fetchSpotProofTail,
  resetSpotGateCache,
  shouldAppendSpotProof,
  withSpotProofTail,
} from "@/lib/v22/spot-gate";
import { buildTradeIxs } from "@/lib/trade-ix";

const k = (): PublicKey => Keypair.generate().publicKey;
const ids = resolveDevnetProgramIds();
const PROG = new PublicKey(ids.wrapper);

beforeEach(() => {
  __setDevnetV22ForTest(true);
  resetLevGuardCache();
  resetSpotGateCache();
});
afterEach(() => __setDevnetV22ForTest(null));

const market = k();
const pool = k();
const baseVault = k();
const quoteVault = k();
const USDC = k();

function pinInfo(o: { quoteMint: PublicKey; active?: boolean; owner?: PublicKey; len?: number }) {
  const data = Buffer.alloc(o.len ?? 272);
  const body = 16;
  pool.toBuffer().copy(data, body + 64);
  baseVault.toBuffer().copy(data, body + 96);
  quoteVault.toBuffer().copy(data, body + 128);
  o.quoteMint.toBuffer().copy(data, body + 192);
  if (o.active !== false) data[body + 244] = 1;
  return { owner: o.owner ?? PROG, data, lamports: 1, executable: false };
}
const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const pin = depthSourcePda(PROG, market);

const fixed = { signer: k(), accountA: k(), accountB: k(), matcherProg: k(), matcherCtx: k(), matcherDelegate: k() };
const tradeParams = (extra: Record<string, unknown> = {}) => ({
  programId: PROG, market, ...fixed,
  takerId: { portfolioId: 1n, positionEpoch: 0n }, lpId: { portfolioId: 2n, positionEpoch: 0n, matcherSequence: 0n },
  marketId: 1n, legs: [10n], size: 10n, limitPriceE6: 1_000_000n, feeBps: 30n, ...extra,
});

describe("fetchSpotProofTail", () => {
  it("collateral-quoted pin: [pool, baseVault, quoteVault, pin], all read-only", async () => {
    const c = { getAccountInfo: vi.fn().mockResolvedValue(pinInfo({ quoteMint: USDC })) };
    const tail = await fetchSpotProofTail(c, PROG, market);
    expect(tail).toEqual([ro(pool), ro(baseVault), ro(quoteVault), ro(pin)]);
    expect(c.getAccountInfo).toHaveBeenCalledTimes(1);
    expect(c.getAccountInfo.mock.calls[0]![0].equals(pin)).toBe(true);
  });
  it("WSOL-quoted pin: the Pyth SOL/USD push feed sits between the quote vault and the pin", async () => {
    const c = { getAccountInfo: vi.fn().mockResolvedValue(pinInfo({ quoteMint: WSOL_MINT })) };
    const tail = await fetchSpotProofTail(c, PROG, market);
    expect(tail).toEqual([ro(pool), ro(baseVault), ro(quoteVault), ro(PYTH_SOL_USD_PUSH_FEED), ro(pin)]);
    expect(PYTH_SOL_USD_PUSH_FEED.toBase58()).toBe("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
  });
  it.each([
    ["missing", null],
    ["inactive", pinInfo({ quoteMint: USDC, active: false })],
    ["wrong owner", pinInfo({ quoteMint: USDC, owner: k() })],
    ["wrong length", pinInfo({ quoteMint: USDC, len: 200 })],
  ])("%s pin: null", async (_n, info) => {
    expect(await fetchSpotProofTail({ getAccountInfo: vi.fn().mockResolvedValue(info) }, PROG, market)).toBeNull();
  });
  it("caches a hit for the session and a miss for ~20 s; a failed read is not cached", async () => {
    const hit = { getAccountInfo: vi.fn().mockResolvedValue(pinInfo({ quoteMint: USDC })) };
    await fetchSpotProofTail(hit, PROG, market);
    await fetchSpotProofTail(hit, PROG, market);
    expect(hit.getAccountInfo).toHaveBeenCalledTimes(1);

    resetSpotGateCache();
    let t = 1_000;
    const miss = { getAccountInfo: vi.fn().mockResolvedValue(null) };
    await fetchSpotProofTail(miss, PROG, market, () => t);
    t += SPOT_PIN_MISS_TTL_MS - 1;
    await fetchSpotProofTail(miss, PROG, market, () => t);
    expect(miss.getAccountInfo).toHaveBeenCalledTimes(1);
    t += 2;
    await fetchSpotProofTail(miss, PROG, market, () => t);
    expect(miss.getAccountInfo).toHaveBeenCalledTimes(2);

    resetSpotGateCache();
    const bad = { getAccountInfo: vi.fn().mockRejectedValue(new Error("rpc down")) };
    expect(await fetchSpotProofTail(bad, PROG, market)).toBeNull();
    expect(bad.getAccountInfo).toHaveBeenCalledTimes(2); // one retry
    bad.getAccountInfo.mockResolvedValue(pinInfo({ quoteMint: USDC }));
    expect(await fetchSpotProofTail(bad, PROG, market)).not.toBeNull();
  });
  it("starts BOTH RPC calls (guard + pin) before either resolves: no extra serial round trip", async () => {
    const started: string[] = [];
    const resolvers: Array<() => void> = [];
    const guardPda = levGuardPda(PROG, market);
    const c = {
      getAccountInfo: vi.fn((addr: PublicKey) => {
        started.push(addr.equals(pin) ? "pin" : addr.equals(guardPda) ? "guard" : "other");
        return new Promise((resolve) => {
          resolvers.push(() => resolve(addr.equals(pin) ? pinInfo({ quoteMint: USDC }) : { owner: PROG, data: Buffer.alloc(8, 1), lamports: 1, executable: false }));
        });
      }),
    };
    // Same expression the hooks use.
    const both = Promise.all([levGuardExists(c, PROG, market), fetchSpotProofTail(c, PROG, market)]);
    await Promise.resolve();
    expect(started.sort()).toEqual(["guard", "pin"]); // both in flight, nothing resolved yet
    resolvers.forEach((r) => r());
    const [guard, tail] = await both;
    expect(guard).toBe(true);
    expect(tail).toHaveLength(4);
  });
});

describe("withSpotProofTail / buildTradeIxs", () => {
  const tail = [ro(pool), ro(baseVault), ro(quoteVault), ro(pin)];
  it("decision: only tags 10 / 119, only with a non-empty tail", () => {
    expect(shouldAppendSpotProof(tail, Uint8Array.from([10]))).toBe(true);
    expect(shouldAppendSpotProof(tail, Uint8Array.from([119]))).toBe(true);
    expect(shouldAppendSpotProof(tail, Uint8Array.from([3]))).toBe(false);
    expect(shouldAppendSpotProof(tail, Uint8Array.from([]))).toBe(false);
    expect(shouldAppendSpotProof(null, Uint8Array.from([10]))).toBe(false);
    expect(shouldAppendSpotProof([], Uint8Array.from([10]))).toBe(false);
  });
  it("no tail (null / absent): byte-identical to today", () => {
    const plain = buildTradeIxs(tradeParams())[0]!;
    const off = buildTradeIxs({ ...tradeParams(), spotProofTail: null })[0]!;
    expect(plain.keys).toHaveLength(7);
    expect(off.keys.map((m) => m.pubkey.toBase58())).toEqual(plain.keys.map((m) => m.pubkey.toBase58()));
    expect(Buffer.from(off.data).equals(Buffer.from(plain.data))).toBe(true);
  });
  it("tail only: 7 trade accounts then the tail; data unchanged", () => {
    const p = tradeParams();
    const plain = buildTradeIxs(p)[0]!;
    const ix = buildTradeIxs({ ...p, spotProofTail: tail })[0]!;
    expect(ix.keys.slice(0, 7)).toEqual(plain.keys);
    expect(ix.keys.slice(7)).toEqual(tail);
    expect(Buffer.from(ix.data).equals(Buffer.from(plain.data))).toBe(true);
  });
  it("tail BEFORE the LevGuard: the guard stays LAST and writable", () => {
    const ix = buildTradeIxs({ ...tradeParams(), spotProofTail: tail, levGuard: true })[0]!;
    expect(ix.keys).toHaveLength(7 + 4 + 1);
    expect(ix.keys.slice(7, 11)).toEqual(tail);
    expect(ix.keys[11]).toEqual({ pubkey: levGuardPda(PROG, market), isSigner: false, isWritable: true });
  });
  it("applies to every leg, and to a tag-119 instruction; ignores a non-trade instruction", () => {
    const ixs = buildTradeIxs({ ...tradeParams(), legs: [4n, 6n], spotProofTail: tail });
    for (const ix of ixs) expect(ix.keys.slice(-4)).toEqual(tail);
    const evict = new TransactionInstruction({ programId: PROG, keys: [ro(k())], data: Buffer.from([119, 0]) });
    expect(withSpotProofTail(evict, tail).keys.slice(-4)).toEqual(tail);
    // Evict form (victim prepended, so the market is at index 2): the tail goes in first, the guard stays last.
    const e2 = new TransactionInstruction({ programId: PROG, keys: [ro(k()), ro(k()), ro(market)], data: Buffer.from([119]) });
    expect(withLevGuardTail(withSpotProofTail(e2, tail), market, true).keys.at(-1)!.pubkey.equals(levGuardPda(PROG, market))).toBe(true);
    const other = new TransactionInstruction({ programId: PROG, keys: [ro(k())], data: Buffer.from([3]) });
    expect(withSpotProofTail(other, tail)).toBe(other);
    expect(other.keys).toHaveLength(1);
  });
});

describe("errors 162 / 163", () => {
  const fail = (code: number) => {
    const e = new Error(`Transaction simulation failed: {"InstructionError":[2,{"Custom":${code}}]}`) as Error & { programId: string | null };
    e.programId = ids.wrapper;
    return e;
  };
  const raw = (code: number): string =>
    `Transaction simulation failed: custom program error: 0x${code.toString(16)}\nProgram ${ids.wrapper} failed: custom program error: 0x${code.toString(16)}`;
  it.each([
    [162, "Opening is paused on this market: its reference pool could not be checked, or its trading fee is below the 0.3% the check needs. Closing still works."],
    [163, "Opening is paused for a moment: the pool price moved away from the mark. Try again shortly. Closing still works."],
  ])("%i reads as the agreed copy, structured and plain", (code, text) => {
    expect(resolveUserMessage(fail(code), { surface: "trade" }).body).toBe(text);
    expect(humanizeError(raw(code))).toBe(text);
  });
  it("constants match", () => {
    expect(SPOT_GATE_COPY.proofMissing).toMatch(/reference pool could not be checked/);
    // prog #840 round 3: 162 also = open fee below the 30 bps band, or no live pool depth reading
    expect(SPOT_GATE_COPY.proofMissing).toMatch(/fee is below the 0\.3%/);
    expect(SPOT_GATE_COPY.deviation).toMatch(/moved away from the mark/);
  });
});

describe("shouldAppendSpotProof: RebalanceReduce (tag 44) is a user close and carries the proof", () => {
  const tail = [ro(pool), ro(baseVault), ro(quoteVault), ro(pin)];
  it("true for tag 44 with a tail, false without (null / undefined / empty)", () => {
    expect(shouldAppendSpotProof(tail, Uint8Array.of(44))).toBe(true);
    expect(shouldAppendSpotProof(null, Uint8Array.of(44))).toBe(false);
    expect(shouldAppendSpotProof(undefined, Uint8Array.of(44))).toBe(false);
    expect(shouldAppendSpotProof([], Uint8Array.of(44))).toBe(false);
  });
  it("other tags stay false (e.g. 45, 0)", () => {
    expect(shouldAppendSpotProof(tail, Uint8Array.of(45))).toBe(false);
    expect(shouldAppendSpotProof(tail, Uint8Array.of(0))).toBe(false);
  });
});
