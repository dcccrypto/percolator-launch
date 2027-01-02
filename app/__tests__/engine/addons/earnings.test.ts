// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
// the builder the vendored SDK has and does not export: ours must send the same bytes in the same account order
import { distribute } from "../../../node_modules/@percolator/lean/dist/src/companions/launcher.js";
import { distributeIx, launchCfg } from "@/lib/engine/addons/launcher/earnings";
import { creatorBps, feeParts, isOurBufferPool, type Split } from "@/lib/engine/addons/launcher/split";

const k = () => Keypair.generate().publicKey;
const THREE: Split = { protocolBps: 2_000n, bufferBps: 1_200n, liquidityBps: 0n }, FOUR: Split = { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n };
const ALL = [{ buffer: true, pool: true }, { buffer: true, pool: false }, { buffer: false, pool: true }, { buffer: false, pool: false }];
/** edges, then pseudo-random amounts of every size up to u64 (a fixed seed: a failure repeats) */
const amounts = (): bigint[] => {
  let s = 0x9e3779b97f4a7c15n;
  const next = () => (s = (s * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n));
  return [0n, 1n, 2n, 7n, 9_999n, 10_000n, 10_001n, 159_886n, 240_000n, 123_456_789_012n, (1n << 64n) - 1n, ...Array.from({ length: 500 }, (_, i) => next() >> BigInt(i % 60))];
};
const of = (fees: bigint, bps: bigint) => (fees * bps) / 10_000n;

describe("creator earnings", () => {
  it("the creator's part is what the chain paid on devnet (tx 58ghUeyv…: 159886 waiting, 108723 to the creator)", () => {
    expect(feeParts(THREE, 159_886n, { buffer: true, pool: true }).creator).toBe(108_723n);
  });
  it("three parts: the creator has the rest after the protocol's and the buffer's, each rounded down; a buffer that cannot be paid goes to the protocol", () => {
    expect(creatorBps(THREE)).toBe(6_800n);
    for (const a of amounts()) for (const x of ALL) {
      const p = of(a, 2_000n), b = of(a, 1_200n), got = feeParts(THREE, a, x);
      expect(got).toEqual({ protocol: x.buffer ? p : p + b, buffer: x.buffer ? b : 0n, liquidity: 0n, creator: a - p - b });
      expect(got.protocol + got.buffer + got.liquidity + got.creator).toBe(a);
      expect(got.creator >= of(a, 6_800n)).toBe(true);
    }
  });
  it("four parts: the creator is exactly 16 % rounded down whenever the pool is there; what cannot be paid goes to the liquidity, without a pool to the creator", () => {
    expect(creatorBps(FOUR)).toBe(1_600n);
    for (const a of amounts()) for (const x of ALL) {
      const p = of(a, 2_000n), b = x.buffer ? of(a, 1_600n) : 0n, c = of(a, 1_600n), got = feeParts(FOUR, a, x);
      expect(got).toEqual(x.pool ? { protocol: p, buffer: b, liquidity: a - p - b - c, creator: c } : { protocol: p, buffer: b, liquidity: 0n, creator: a - p - b });
      expect(got.protocol + got.buffer + got.liquidity + got.creator).toBe(a);
      expect(got.liquidity >= 0n && got.creator >= 0n).toBe(true);
    }
  });
});

describe("Distribute", () => {
  const program = k(), a = { cfg: k(), record: k(), percolator: k(), dex: k(), market: k(), splitPda: k(), mint: k(), dexVault: k(), protocolTok: k(), creatorTok: k(), tokenProgram: k(), bufTok: k(), bufPool: k() };
  const flat = (ix: ReturnType<typeof distributeIx>) => ix.keys.map((x) => `${x.pubkey.toBase58()} ${x.isSigner} ${x.isWritable}`);
  it("is byte for byte the SDK's own", () => {
    const ours = distributeIx(program, a), sdk = distribute(program, a as Record<string, PublicKey>);
    expect(ours.programId.equals(sdk.programId)).toBe(true);
    expect(Buffer.from(ours.data)).toEqual(Buffer.from(sdk.data));
    expect(flat(ours)).toEqual(flat(sdk as unknown as typeof ours));
  });
  it("for the liquidity's part it appends the pool's config (read) and its account (written), and nothing else changes", () => {
    const cfg = k(), portfolio = k(), plain = distributeIx(program, a), with_ = distributeIx(program, { ...a, liquidity: { cfg, portfolio } });
    expect(with_.programId.equals(plain.programId)).toBe(true); expect(Buffer.from(with_.data)).toEqual(Buffer.from(plain.data));
    expect(flat(with_)).toEqual([...flat(plain), `${cfg.toBase58()} false false`, `${portfolio.toBase58()} false true`]);
    expect(flat(distributeIx(program, { ...a, liquidity: { cfg } }))).toEqual([...flat(plain), `${cfg.toBase58()} false false`]);
  });
});

describe("the loss buffer that is paid is this market's own", () => {
  const cfg = { insuranceModule: k(), percolator: k(), dex: k(), quoteMint: k() }, key = k(), MARKET_ID = 77n;
  const data = Buffer.alloc(424); data.writeBigUInt64LE(MARKET_ID, 8);
  const pool = (change: (b: Buffer) => void = () => {}) => {
    const b = Buffer.alloc(168); b.writeUInt32LE(0x50534e49, 0); b[5] = 1;
    cfg.percolator.toBuffer().copy(b, 24); cfg.dex.toBuffer().copy(b, 56); key.toBuffer().copy(b, 88); cfg.quoteMint.toBuffer().copy(b, 120); b.writeBigUInt64LE(MARKET_ID, 160);
    change(b); return { owner: cfg.insuranceModule, data: b };
  };
  const ours = (p: ReturnType<typeof pool> | null) => isOurBufferPool(cfg, { key, data }, p);
  const other = (at: number) => (b: Buffer) => { k().toBuffer().copy(b, at); };
  it("a right pool is taken; no account is not one", () => { expect(ours(pool())).toBe(true); expect(ours(null)).toBe(false); });
  it.each([
    ["owner", { ...pool(), owner: k() }],
    ["size, longer", { ...pool(), data: Buffer.concat([pool().data, Buffer.alloc(1)]) }],
    ["size, shorter", { ...pool(), data: pool().data.subarray(0, 167) }],
    ["magic", pool((b) => b.writeUInt32LE(0x50534e48, 0))],
    ["kind", pool((b) => { b[5] = 2; })],
    ["percolator", pool(other(24))],
    ["dex", pool(other(56))],
    ["market", pool(other(88))],
    ["mint", pool(other(120))],
    ["marketId", pool((b) => b.writeBigUInt64LE(MARKET_ID - 1n, 160))],
  ])("%s changed: not ours", (_what, p) => { expect(ours(p)).toBe(false); });
});

describe("the launcher config", () => {
  it("is refused when it is missing or not the launcher program's", async () => {
    const program = k(), ctx = (a: unknown) => ({ dep: { launcher: { program, cfg: k() } }, conn: { getAccountInfo: async () => a } }) as never;
    for (const a of [null, { owner: k(), data: Buffer.alloc(448) }]) await expect(launchCfg(ctx(a))).rejects.toThrow(/not owned by the launcher/);
  });
});
