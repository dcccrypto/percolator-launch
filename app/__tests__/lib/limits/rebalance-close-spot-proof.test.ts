// @vitest-environment node
/**
 * LT-1: on a market with an ACTIVE depth-source pin, the owner-signed close (RebalanceReduce, tag 44) carries the spot-proof tail
 * AFTER its 3 fixed accounts; without a pin the instruction is byte-identical to before. The pin is read in parallel with the
 * market read (no extra serial round trip).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { resetSpotGateCache, depthSourcePda } from "@/lib/v22/spot-gate";
import { buildRebalanceCloseIxs } from "@/lib/limits/rebalance-ixs";

const sendTxMock = vi.fn();
vi.mock("@/lib/tx", () => ({ sendTx: (a: unknown) => sendTxMock(a) }));
vi.mock("@/lib/v18-wire", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchPortfolioIdentity: vi.fn(async () => ({ portfolioId: 5n, matcherSequence: 0n, positionEpoch: 2n })),
}));
import { closeViaRebalanceReduce } from "@/lib/limits/rebalance-close";

const k = (): PublicKey => Keypair.generate().publicKey;
const programId = k();
const market = k();
const owner = k();
const portfolio = k();
const pool = k();
const baseVault = k();
const quoteVault = k();
const quoteMint = k();
const pin = depthSourcePda(programId, market);

function pinInfo() {
  const data = Buffer.alloc(272);
  pool.toBuffer().copy(data, 16 + 64);
  baseVault.toBuffer().copy(data, 16 + 96);
  quoteVault.toBuffer().copy(data, 16 + 128);
  quoteMint.toBuffer().copy(data, 16 + 192);
  data[16 + 244] = 1;
  return { owner: programId, data, lamports: 1, executable: false };
}

const params = (getAccountInfo: unknown) => ({
  connection: { getAccountInfo } as never,
  wallet: {} as never,
  programId, market, owner, portfolio,
  beforeQ: 5n, reduceQ: 5n, marketId: 1n, pythCrankAccount: null,
});

/** sendTx is made to fail with a non-18 error so we only inspect the instructions it was handed. */
async function sentIxs(getAccountInfo: unknown): Promise<TransactionInstruction[]> {
  sendTxMock.mockRejectedValueOnce(new Error("stop"));
  await expect(closeViaRebalanceReduce(params(getAccountInfo))).rejects.toThrow("stop");
  return (sendTxMock.mock.calls.at(-1)![0] as { instructions: TransactionInstruction[] }).instructions;
}

beforeEach(() => {
  sendTxMock.mockReset();
  resetSpotGateCache();
});

describe("closeViaRebalanceReduce spot-proof tail", () => {
  it("pinned market: tag 44 keys end with [pool, baseVault, quoteVault, (no WSOL feed), pin], read-only, after the 3 fixed accounts", async () => {
    const gai = vi.fn(async (key: PublicKey) => (key.equals(pin) ? pinInfo() : null));
    const ixs = await sentIxs(gai);
    const t44 = ixs[ixs.length - 1]!;
    expect(t44.data[0]).toBe(44);
    expect(t44.keys.slice(0, 3).map((m) => m.pubkey.toBase58())).toEqual([owner, market, portfolio].map((x) => x.toBase58()));
    const tail = t44.keys.slice(3);
    expect(tail.map((m) => m.pubkey.toBase58())).toEqual([pool, baseVault, quoteVault, pin].map((x) => x.toBase58()));
    expect(tail.every((m) => !m.isSigner && !m.isWritable)).toBe(true);
    expect(t44.keys).toHaveLength(7);
  });
  it("pin read and market read are issued together (both in flight before either resolves)", async () => {
    let inflight = 0;
    let peak = 0;
    const gai = vi.fn(async (key: PublicKey) => {
      inflight++;
      peak = Math.max(peak, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      return key.equals(pin) ? pinInfo() : null;
    });
    await sentIxs(gai);
    expect(peak).toBeGreaterThanOrEqual(2);
  });
  it("unpinned market: instructions are byte-identical to the plain build", async () => {
    const ixs = await sentIxs(vi.fn(async () => null));
    const plain = buildRebalanceCloseIxs({ programId, market, owner, portfolio, reduceQ: 5n, pythCrankAccount: null, portfolioId: 5n, positionEpoch: 2n });
    expect(ixs).toHaveLength(plain.length);
    ixs.forEach((ix, i) => {
      expect(Buffer.from(ix.data).equals(Buffer.from(plain[i]!.data))).toBe(true);
      expect(ix.keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable])).toEqual(plain[i]!.keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable]));
      expect(ix.programId.equals(plain[i]!.programId)).toBe(true);
    });
  });
});

describe("closeViaRebalanceReduce: 150 drops the cached pin, refetches, retries once with the NEW keys", () => {
  it("re-pinned pool: the retry carries the new tail; a second 150 is not retried again", async () => {
    const poolB = k();
    const infoB = pinInfo();
    poolB.toBuffer().copy(infoB.data, 16 + 64);
    sendTxMock.mockRejectedValueOnce(new Error('Transaction simulation failed: {"InstructionError":[1,{"Custom":150}]}'));
    sendTxMock.mockResolvedValueOnce("sig1");
    const gai = vi.fn();
    const p = params(gai);
    let pinReads = 0;
    gai.mockImplementation(async (key: PublicKey) => {
      if (!key.equals(pin)) return null;
      return pinReads++ === 0 ? pinInfo() : infoB;
    });
    await closeViaRebalanceReduce(p).catch(() => undefined);
    expect(sendTxMock).toHaveBeenCalledTimes(2);
    const first = (sendTxMock.mock.calls[0]![0] as { instructions: TransactionInstruction[] }).instructions.at(-1)!;
    const second = (sendTxMock.mock.calls[1]![0] as { instructions: TransactionInstruction[] }).instructions.at(-1)!;
    expect(first.keys[3]!.pubkey.equals(pool)).toBe(true);
    expect(second.keys[3]!.pubkey.equals(poolB)).toBe(true);
  });
  it("only one retry: a second 150 propagates", async () => {
    const gai = vi.fn(async (key: PublicKey) => (key.equals(pin) ? pinInfo() : null));
    sendTxMock.mockRejectedValue(new Error('Transaction simulation failed: {"InstructionError":[1,{"Custom":150}]}'));
    await expect(closeViaRebalanceReduce(params(gai))).rejects.toThrow(/150/);
    expect(sendTxMock).toHaveBeenCalledTimes(2);
  });
  it("pin known, refetch fails after a 150: the close copy surfaces and no second tx is sent", async () => {
    let pinReads = 0;
    const gai = vi.fn(async (key: PublicKey) => {
      if (!key.equals(pin)) return null;
      if (pinReads++ === 0) return pinInfo();
      throw new Error("rpc down");
    });
    sendTxMock.mockRejectedValueOnce(new Error('Transaction simulation failed: {"InstructionError":[1,{"Custom":150}]}'));
    await expect(closeViaRebalanceReduce(params(gai))).rejects.toThrow(/reference pool/);
    expect(sendTxMock).toHaveBeenCalledTimes(1);
  });
});
