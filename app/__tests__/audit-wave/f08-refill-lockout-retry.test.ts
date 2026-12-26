// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";
import { openTradingFlow, type EnableChain } from "@/lib/engine/addons/views/enable";
import { U } from "@/lib/engine/addons/token-launch/terms";

function refillFixture() {
  const creator = Keypair.generate().publicKey, market = Keypair.generate().publicKey, lpPortfolio = Keypair.generate().publicKey, cfgAddress = Keypair.generate().publicKey;
  const st: EnableChain = {
    stage: "no-liquidity", lpEquity: 0n, lpAuth: creator, closed: false,
    cfg: { lpAuth: creator, lpPortfolio } as never, cfgAddress,
    market: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, walletBalance: 5_000n * U,
  };
  const ctx = {
    conn: {},
    lean: { deployment: { quoteMint: Keypair.generate().publicKey, programs: {} }, client: { deposit: async () => [] }, isTransientError: (c: number | null) => c === 106, explainError: (e: unknown) => String(e) },
    dep: { risk: { program: Keypair.generate().publicKey } },
  } as never;
  return { creator, market, st, ctx };
}

describe("F08: openTradingFlow refill retry double-prompt & 150s lockout on pre-broadcast non-EngineRefusal", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: EngineRefusal (custom code 108) clears refills hold so immediate retry succeeds", async () => {
    const { creator, market, st, ctx } = refillFixture();
    let attempt = 0;
    const wallet = { publicKey: creator, signTransaction: vi.fn(async (tx: Transaction) => tx) };
    const sender = vi.fn(async ({ wallet: w }: { wallet: typeof wallet }) => {
      await w.signTransaction(new Transaction());
      if (++attempt === 1) throw new Error("Transaction simulation failed: custom program error: 0x6c");
      return "sig-2";
    });
    const read = vi.fn(async () => (attempt >= 2 ? { ...st, stage: "ready" as const, lpEquity: 100n * U } : st));
    await expect(openTradingFlow({ ctx, wallet, sender: sender as never, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read })).rejects.toThrow();
    const res = await openTradingFlow({ ctx, wallet, sender: sender as never, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read });
    expect(res.signatures).toEqual(["sig-2"]);
  });

  it("repro-a: definite pre-broadcast 403 refusal (no custom code) leaves creator locked out for 150s (REFILL_PENDING)", async () => {
    const { creator, market, st, ctx } = refillFixture();
    let attempt = 0;
    const wallet = { publicKey: creator, signTransaction: vi.fn(async (tx: Transaction) => tx) };
    const sender = vi.fn(async ({ wallet: w }: { wallet: typeof wallet }) => {
      await w.signTransaction(new Transaction());
      if (++attempt === 1) throw new Error("403 Forbidden: RPC rejected request");
      return "sig-2";
    });
    const read = vi.fn(async () => (attempt >= 2 ? { ...st, stage: "ready" as const, lpEquity: 100n * U } : st));
    await expect(openTradingFlow({ ctx, wallet, sender: sender as never, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read })).rejects.toThrow("403 Forbidden");
    const res = await openTradingFlow({ ctx, wallet, sender: sender as never, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read });
    expect(res.signatures).toEqual(["sig-2"]);
  });

  it("repro-b: refill runs through sendWithRetry (attempts=6) and auto-reopens wallet after signing on transient error", async () => {
    const { creator, market, st, ctx } = refillFixture();
    let signCalls = 0;
    const wallet = { publicKey: creator, signTransaction: vi.fn(async (tx: Transaction) => { signCalls++; return tx; }) };
    const sender = vi.fn(async ({ wallet: w }: { wallet: typeof wallet }) => {
      await w.signTransaction(new Transaction());
      if (signCalls === 1) throw new Error('Transaction failed: {"InstructionError":[3,{"Custom":106}]}');
      return "sig-2";
    });
    const read = vi.fn(async () => (signCalls >= 2 ? { ...st, stage: "ready" as const, lpEquity: 100n * U } : st));
    await openTradingFlow({ ctx, wallet, sender: sender as never, sleep: async () => {} }, { market, creator, lpAmount: 100n * U, refill: true }, { read }).catch(() => {});
    expect(signCalls).toBe(1);
  });
});
