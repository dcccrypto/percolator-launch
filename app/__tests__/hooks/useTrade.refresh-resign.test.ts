/** #4032 council r2 (R1-4 partial): the refresh-kind tx of a multi-asset trade must ALSO fire resign.beforeSend (hooks/useTrade.ts sendTrade).
 * Mutant: skip it for kind === "refresh". Harness copied from useTrade.resign-trigger.test.ts. */
/**
 * v2.2 QA FUND-6 / E-121: the app's peer-refresh retry (the stale positioned peers' cranks added to the SAME transaction after a
 * Custom(121)) must run on a deployment that sets ONLY NEXT_PUBLIC_DEVNET_V22 (v2.2 builds on the v2.1 programs), and stay off with neither flag.
 * Harness copied from useTrade.v21-order-alone.test.ts; the refresh planner is mocked (its own planner suite: lib/v22/trade-refresh.test.ts).
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __resetLotRegistryForTest, observeLotExp } from "@/lib/v22/lot-registry";
import { LAYOUT_V22, WRAPPER_ACCOUNT_MAGIC, ACCOUNT_KIND } from "@/lib/v22/sdk";

const mocks = vi.hoisted(() => ({
  planTradeRefresh: vi.fn(),
  useConnectionCompat: vi.fn(),
  useWalletCompat: vi.fn(),
  useSlabState: vi.fn(),
  sendTx: vi.fn(),
  sendTxWaiting: vi.fn(),
  simulateForGate: vi.fn(),
  isV17Account: vi.fn(),
  parsePortfolioV17: vi.fn(),
  deriveMatcherDelegate: vi.fn(),
  getLivePriceSnapshot: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useConnectionCompat: mocks.useConnectionCompat,
  useWalletCompat: mocks.useWalletCompat,
}));

vi.mock("@/components/providers/SlabProvider", () => ({
  useSlabState: mocks.useSlabState,
}));

vi.mock("@/lib/tx", () => ({
  sendTx: mocks.sendTx,
  sendTxWaiting: mocks.sendTxWaiting,
  prewarmTxLanding: vi.fn(),
  simulateForGate: mocks.simulateForGate,
  SimulationRefusal: class SimulationRefusal extends Error {},
  buildBatchTx: vi.fn(),
  signAllCompat: vi.fn(),
  broadcastSignedTx: vi.fn(),
  getPriorityFee: vi.fn(),
}));

vi.mock("@/lib/market-lp", () => ({
  resolveMarketLp: vi.fn(async () => ({
    pubkey: new PublicKey(new Uint8Array(32).fill(13)),
    data: new Uint8Array(0),
    owner: new PublicKey(new Uint8Array(32).fill(14)),
    portfolioId: 1n,
    matcherProg: new PublicKey(new Uint8Array(32).fill(15)),
    matcherCtx: new PublicKey(new Uint8Array(32).fill(16)),
    matcherDelegate: new PublicKey(new Uint8Array(32).fill(17)),
    reason: "asset-admin",
  })),
}));

vi.mock("@/lib/v18-wire", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchPortfolioIdentity: vi.fn(async () => ({ portfolioId: 2n, matcherSequence: 0n, positionEpoch: 0n })),
  fetchAssetMarketId: vi.fn(async () => 1n),
  readPortfolioIdentity: () => ({ portfolioId: 2n, matcherSequence: 0n, positionEpoch: 0n }),
  readAssetMarketId: () => 1n,
}));

vi.mock("@/lib/programAllowlist", () => ({
  isKnownProgram: () => true,
  assertKnownProgram: () => {},
  // #2381: useTrade now pins the CPI matcher via assertCanonicalMatcher — stub it
  // (like assertKnownProgram) so this portfolio-selection test isn't coupled to the
  // canonical-matcher check (which has its own dedicated coverage).
  assertCanonicalMatcher: () => {},
}));

vi.mock("@/lib/oraclePrice", () => ({
  detectOracleMode: () => "admin",
  // GH#2525: useTrade now cross-checks the off-chain feed against the on-chain
  // price before deriving a slippage limit. Returning the same $1.00 the slab
  // fixture carries keeps this suite focused on portfolio selection instead of
  // tripping that guard.
  resolveMarketPriceE6: () => 1_000_000n,
}));

vi.mock("@/lib/priceStore/priceStore", () => ({
  getLivePriceSnapshot: mocks.getLivePriceSnapshot,
}));

vi.mock("@percolatorct/sdk", async () => {
  const actual =
    await vi.importActual<typeof import("@percolatorct/sdk")>(
      "@percolatorct/sdk",
    );

  return {
    ...actual,
    isV17Account: mocks.isV17Account,
    parsePortfolioV17: mocks.parsePortfolioV17,
    deriveMatcherDelegate: mocks.deriveMatcherDelegate,
  };
});

vi.mock("@/lib/owner-portfolio", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  findOwnerPortfolio: vi.fn(async () => new PublicKey(new Uint8Array(32).fill(21))),
}));
vi.mock("@/lib/v22/trade-refresh-wire", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  planTradeRefresh: mocks.planTradeRefresh,
  // order broadcast -> on-chain 22 -> refresh tx -> order again (the two-tx path), through the hook's real sendTrade().
  sendMultiAssetOrder: async (_c: unknown, _i: unknown, send: (ixs: unknown[], kind: string) => Promise<string>) => {
    await send([], "order");
    await send([], "refresh");
    const signature = await send([], "order");
    return { signature, path: "two-tx", cycles: 1 };
  },
}));
vi.mock("@/lib/v22/trade-refresh", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  marketAssetSlots: () => 2,
}));
vi.mock("@/lib/limits/trade-fee-resolve", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchTradeFeeBps: vi.fn(async () => 30n),
  resolveTradeFeeBps: () => ({ feeBps: 30n }) as never, // the batched read's pure fee resolve: the same cap fetchTradeFeeBps serves
  sendWithUtilFeeRetry: async (send: (raised: boolean) => Promise<string>) => send(false),
  sendWithConfirmedFeeCap: async (send: (raised: boolean) => Promise<string>) => send(false),
}));

import { useTrade } from "@/hooks/useTrade";

const programId = new PublicKey(new Uint8Array(32).fill(12));
const walletPk = new PublicKey(new Uint8Array(32).fill(11));
const takerPortfolio = new PublicKey(new Uint8Array(32).fill(21));
const peerCrankProgram = new PublicKey(new Uint8Array(32).fill(99));

function wrapperRefusal(code: number): Error & { programId: string } {
  const e = new Error(`Transaction simulation failed: {"InstructionError":[2,{"Custom":${code}}]}`) as Error & { programId: string };
  e.programId = programId.toBase58();
  return e;
}

function market(lotExp: number): Uint8Array {
  const L = LAYOUT_V22;
  const d = new Uint8Array(L.marketGroupOff + L.marketGroupLen + L.assetSlotStride);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, WRAPPER_ACCOUNT_MAGIC, true);
  v.setUint16(8, L.version, true);
  d[10] = ACCOUNT_KIND.Market;
  d[L.marketGroupOff + L.marketGroupLen + L.wrapperSlot.profileLotExp] = lotExp;
  return d;
}


// J10: the order's chain reads are ONE batched read; it serves the SAME answers this connection's getAccountInfo gives per account (same helper as resign-trigger).
function withBatchedRead<C extends { getAccountInfo: unknown }>(c: C) {
  const ai = c.getAccountInfo as (k: PublicKey, cm?: string) => Promise<unknown>;
  return {
    ...c,
    getMultipleAccountsInfoAndContext: vi.fn(async (keys: PublicKey[]) => ({
      context: { slot: 1 },
      value: await Promise.all(keys.map(async (k, i) => ((await ai(k, "confirmed")) ?? (i < 3 ? { data: Buffer.alloc(64), owner: PublicKey.default } : null)))),
    })),
  };
}

describe("useTrade: multi-asset refresh-kind send fires the re-sign hook (council r2 R1-4)", () => {
  let seq = 200;
  let slabAddress = "";
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendTxWaiting.mockReset();
    mocks.planTradeRefresh.mockReset();
    slabAddress = new PublicKey(new Uint8Array(32).fill(seq++)).toBase58();
    __resetLotRegistryForTest();
    mocks.isV17Account.mockReturnValue(true);
    mocks.parsePortfolioV17.mockReturnValue({ owner: walletPk, legs: [{ active: true }] });
    mocks.deriveMatcherDelegate.mockReturnValue([new PublicKey(new Uint8Array(32).fill(17)), 254]);
    mocks.getLivePriceSnapshot.mockReturnValue({ priceUsd: 1, priceE6: 1_000_000n, price: 1, change24h: null, high24h: null, low24h: null, loading: false });
    mocks.simulateForGate.mockResolvedValue({ err: null, rpcFailed: false, logs: [], unitsConsumed: 300_000 });
    mocks.useConnectionCompat.mockReturnValue({ connection: withBatchedRead({ getProgramAccounts: vi.fn().mockResolvedValue([{ pubkey: takerPortfolio, account: { data: Buffer.from([1]) } }]), getAccountInfo: vi.fn().mockResolvedValue(null) }) });
    mocks.useWalletCompat.mockReturnValue({ publicKey: walletPk, connected: true });
    mocks.useSlabState.mockReturnValue({
      config: { oracleAuthority: PublicKey.default, indexFeedId: PublicKey.default, authorityPriceE6: 1_000_000n },
      accounts: [], raw: Buffer.from(market(0)), programId, wrapperConfigV17: { oracleMode: 0 }, refresh: vi.fn(), slabAddress,
    });
  });
  afterEach(() => { __setDevnetV21ForTest(null); __setDevnetV22ForTest(null); });

  const peerCrank = { programId: peerCrankProgram, keys: [], data: Buffer.from([5]) } as unknown as TransactionInstruction;
  const withPeers = () => mocks.planTradeRefresh.mockResolvedValue({ cranks: [{ role: "peer" }], instructions: [peerCrank, { programId, keys: [], data: Buffer.from([10]) } as unknown as TransactionInstruction] });

  async function run(cbs: { onResign?: () => void; onConfirming?: () => void }) {
    observeLotExp(slabAddress, market(0));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, unmount } = renderHook(() => useTrade(slabAddress));
      let err: unknown = null;
      await act(async () => {
        const p = result.current.trade({ lpIdx: 0, userIdx: 0, size: 1_000_000n, ...cbs } as never).then(() => {}, (e) => { err = e; });
        await vi.advanceTimersByTimeAsync(20_000);
        await p;
      });
      unmount();
      return err;
    } finally {
      vi.useRealTimers();
    }
  }

  it("order broadcast, then the refresh tx send -> onResign BEFORE the refresh send; refresh broadcast -> onRefreshConfirming, not onConfirming; order again -> onResign again", async () => {
    __setDevnetV21ForTest(false);
    __setDevnetV22ForTest(true);
    const events: string[] = [];
    let n = 0;
    mocks.sendTxWaiting.mockImplementation(async (o: { onProgress?: (ms: number) => void }) => {
      n++;
      events.push(`send#${n}`);
      o.onProgress?.(0); // broadcast
      return `sig${n}`;
    });
    await run({
      onResign: () => events.push("onResign"),
      onConfirming: () => events.push("onConfirming"),
      onRefreshConfirming: () => events.push("onRefreshConfirming"),
    } as never);
    expect(events).toEqual([
      "send#1", "onConfirming",
      "onResign", "send#2", "onRefreshConfirming",
      "onResign", "send#3", "onConfirming",
    ]);
  });
});
