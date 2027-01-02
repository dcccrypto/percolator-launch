// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #3:
 * `openTradingFlow` (`lib/engine/addons/views/enable.ts:264-278`):
 * When `refill: true` (adding liquidity to an emptied market), `refills.set(key, Date.now())` runs
 * as soon as `wallet.signTransaction` resolves. On error, `refills.delete(key)` ONLY runs if:
 *   `e instanceof EngineRefusal || isNotBroadcast(e) || NODE_SAID_NO.test(e.message)`
 * where `NODE_SAID_NO = /^\s*4(?!08|29)\d\d\b/`.
 * Standard Solana RPC preflight/simulation refusals without a custom program error code (e.g.,
 * "failed to send transaction: Transaction simulation failed: Attempt to debit an account but found
 * no record of a prior credit." or "RPC error: 400 Bad Request" or "Transaction simulation failed:
 * Insufficient funds for fee") are NOT EngineRefusal, NOT marked NOT_BROADCAST, and do NOT start
 * with `4xx`. So `refills.delete(key)` is SKIPPED, locking the creator out with REFILL_PENDING for
 * 150 seconds across reloads and tabs even though nothing was broadcast!
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";
import { openTradingFlow, REFILL_PENDING, type EnableChain } from "@/lib/engine/addons/views/enable";
import type { AddonsContext } from "@/lib/engine/addons/context";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;

function mkChain(creator: ReturnType<typeof k>, market: ReturnType<typeof k>): EnableChain {
  return {
    stage: "no-lp",
    closed: false,
    cfg: { lpAuth: creator, lpPortfolio: k(), market, marketId: 1n } as any,
    cfgAddress: k(),
    market: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
    walletBalance: 5_000n * U,
  };
}

function mkCtx(): AddonsContext {
  return {
    conn: { getAccountInfo: async () => null } as any,
    dep: { risk: { program: k() } },
    lean: { deployment: { dex: k(), quoteMint: k(), programs: { percolator: k() } }, client: { deposit: async () => [] }, isTransientError: (c: number | null) => c === 106, explainError: (e: unknown) => String(e) },
  } as any;
}

describe("aw2-02: openTradingFlow refill 150s lockout on plain preflight/RPC refusals", () => {
  beforeEach(() => { window.localStorage.clear(); });
  afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

  it("control: bare '400 Bad Request' clears refill hold so the next press succeeds immediately", async () => {
    const creator = k(), market = k(), ctx = mkCtx();
    let ready = false;
    const read = async (): Promise<EnableChain> => ready ? { ...mkChain(creator, market), stage: "ready" } : mkChain(creator, market);
    const wallet = { publicKey: creator, signTransaction: vi.fn(async (tx: Transaction) => tx) };
    const sender = vi.fn()
      .mockImplementationOnce(async ({ wallet: w }: any) => { await w.signTransaction(new Transaction()); throw new Error("400 Bad Request: preflight failed"); })
      .mockImplementationOnce(async ({ wallet: w }: any) => { await w.signTransaction(new Transaction()); ready = true; return "sig-ok"; });

    await expect(openTradingFlow({ ctx, wallet, sender, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read })).rejects.toThrow(/400 Bad Request/);
    const res = await openTradingFlow({ ctx, wallet, sender, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read });
    expect(res.signatures).toEqual(["sig-ok"]);
  });

  it("repro: standard web3.js preflight refusal ('failed to send transaction: Transaction simulation failed: Attempt to debit...') leaves creator locked for 150s (REFILL_PENDING)", async () => {
    const creator = k(), market = k(), ctx = mkCtx();
    let ready = false;
    const read = async (): Promise<EnableChain> => ready ? { ...mkChain(creator, market), stage: "ready" } : mkChain(creator, market);
    const wallet = { publicKey: creator, signTransaction: vi.fn(async (tx: Transaction) => tx) };
    const sender = vi.fn()
      .mockImplementationOnce(async ({ wallet: w }: any) => {
        await w.signTransaction(new Transaction());
        throw new Error("failed to send transaction: Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.");
      })
      .mockImplementationOnce(async ({ wallet: w }: any) => {
        await w.signTransaction(new Transaction());
        ready = true;
        return "sig-ok";
      });

    // First press fails cleanly in node preflight simulation (no tx broadcast!)
    await expect(openTradingFlow({ ctx, wallet, sender, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read })).rejects.toThrow(/Attempt to debit/);

    // Creator adds SOL and immediately presses Add liquidity again -> must NOT hit 150s REFILL_PENDING!
    const res = await openTradingFlow({ ctx, wallet, sender, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read });
    expect(res.signatures).toEqual(["sig-ok"]);
    expect(window.localStorage.getItem(`percolator:refill:${market.toBase58()}`)).toBeNull();
  });
});
