/**
 * Council job910-4034 F6 (hook level): chain RPCs made between the confirm click and the wallet hand-off.
 * Warm busy-LP key cache = 1 (the snapshot batch); cold = 2 (LP resolve + snapshot). Harness copied from useTrade.refresh-resign.test.ts.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __resetLotRegistryForTest, observeLotExp } from "@/lib/v22/lot-registry";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as C from "@/lib/limits/constants";
import { marketOffsets } from "@/lib/v22/market-offsets";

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
  resolveLp: vi.fn(),
}));
const chainCalls = vi.hoisted(() => ({ n: 0, names: [] as string[] }));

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
vi.mock("@/lib/limits/lp-discovery", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveLpAccounts: (...a: unknown[]) => { chainCalls.n++; chainCalls.names.push("resolveLpAccounts"); return mocks.resolveLp(...a); },
}));
vi.mock("@/lib/limits/trade-fee-resolve", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchTradeFeeBps: vi.fn(async () => 30n),
  resolveTradeFeeBps: () => ({ feeBps: 30n }) as never, // the batched read's pure fee resolve: the same cap fetchTradeFeeBps serves
  sendWithUtilFeeRetry: async (send: (raised: boolean) => Promise<string>) => send(false),
  sendWithConfirmedFeeCap: async (send: (raised: boolean) => Promise<string>) => send(false),
}));

import { prewarmTradeSubmission, useTrade } from "@/hooks/useTrade";
import { __resetBusyLpKeyCacheForTest } from "@/lib/v22/fresh-busy-fee";

const programId = new PublicKey(new Uint8Array(32).fill(12));
const walletPk = new PublicKey(new Uint8Array(32).fill(11));
const takerPortfolio = new PublicKey(new Uint8Array(32).fill(21));
const peerCrankProgram = new PublicKey(new Uint8Array(32).fill(99));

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


__setDevnetV22ForTest(true); // the fixture offsets below are the v2.2 layout
const FX = join(__dirname, "..", "fixtures", "v22-growth");
const GROWTH_MARKET0 = new Uint8Array(Buffer.from((JSON.parse(readFileSync(join(FX, "chillhouse-t.market.json"), "utf8")) as { data: string }).data, "base64"));
// the live slab binds the vault LP the lookup resolves (fill 77), as in busy-fee-guard-lp.test.ts
const GROWTH_MARKET = GROWTH_MARKET0.slice();
{
  const b = marketOffsets(GROWTH_MARKET).wrapperOff(0) + C.ASSET_VAULT_LP_OFF;
  GROWTH_MARKET[b + C.AV_FLAGS] = C.ASSET_VAULT_LP_FLAG_BOUND;
  GROWTH_MARKET.fill(77, b + C.AV_VAULT_LP_PORTFOLIO, b + C.AV_VAULT_LP_PORTFOLIO + 32);
}
__setDevnetV22ForTest(null);
const GROWTH_LP = new Uint8Array(Buffer.from((JSON.parse(readFileSync(join(FX, "chillhouse-t.lp.json"), "utf8")) as { data: string }).data, "base64"));
const slabAddressRef = { current: "" };
const LP_PK = new PublicKey(new Uint8Array(32).fill(77));

/** A connection whose every RPC method is counted (the busy-LP lookup counts through the mocked resolveLpAccounts above). */
function countedConnection() {
  const base = withBatchedRead({
    getProgramAccounts: vi.fn().mockResolvedValue([{ pubkey: takerPortfolio, account: { data: Buffer.from([1]) } }]),
    getAccountInfo: vi.fn().mockResolvedValue(null),
    getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map(() => null)),
  }) as Record<string, unknown>;
  // the snapshot batch: the market's live bytes, the busy LP's bytes, a generic account for the rest
  base.getMultipleAccountsInfoAndContext = vi.fn(async (keys: PublicKey[]) => ({
    context: { slot: 1 },
    value: keys.map((k) => (k.toBase58() === slabAddressRef.current ? { data: Buffer.from(GROWTH_MARKET), owner: programId } : k.equals(LP_PK) ? { data: Buffer.from(GROWTH_LP), owner: programId } : { data: Buffer.alloc(64), owner: programId })),
  }));
  const counted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) {
    counted[k] = typeof v === "function" ? (...a: unknown[]) => { chainCalls.n++; chainCalls.names.push(k); return (v as (...x: unknown[]) => unknown)(...a); } : v;
  }
  return counted;
}

describe("useTrade: pre-wallet chain reads on the confirm click (council job910-4034 F6)", () => {
  let seq = 230;
  let slabAddress = "";
  let connection: Record<string, unknown>;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendTxWaiting.mockReset();
    slabAddress = new PublicKey(new Uint8Array(32).fill(seq++)).toBase58();
    slabAddressRef.current = slabAddress;
    __resetLotRegistryForTest();
    __resetBusyLpKeyCacheForTest();
    __setDevnetV21ForTest(false);
    __setDevnetV22ForTest(true);
    mocks.isV17Account.mockReturnValue(true);
    mocks.parsePortfolioV17.mockReturnValue({ owner: walletPk, legs: [{ active: true }] });
    mocks.deriveMatcherDelegate.mockReturnValue([new PublicKey(new Uint8Array(32).fill(17)), 254]);
    mocks.getLivePriceSnapshot.mockReturnValue({ priceUsd: 1, priceE6: 1_000_000n, price: 1, change24h: null, high24h: null, low24h: null, loading: false });
    mocks.simulateForGate.mockResolvedValue({ err: null, rpcFailed: false, logs: [], unitsConsumed: 300_000 });
    mocks.resolveLp.mockResolvedValue({ lpPortfolio: LP_PK });
    connection = countedConnection();
    mocks.useConnectionCompat.mockReturnValue({ connection });
    mocks.useWalletCompat.mockReturnValue({ publicKey: walletPk, connected: true });
    mocks.useSlabState.mockReturnValue({
      config: { oracleAuthority: PublicKey.default, indexFeedId: PublicKey.default, authorityPriceE6: 1_000_000n },
      accounts: [], raw: Buffer.from(GROWTH_MARKET), programId, wrapperConfigV17: { oracleMode: 0, tradeFeeBps: 30n }, refresh: vi.fn(), slabAddress,
    });
  });
  afterEach(() => { __setDevnetV21ForTest(null); __setDevnetV22ForTest(null); });

  async function clickAndCount(prefetch: boolean): Promise<{ names: string[]; walletReached: boolean }> {
    observeLotExp(slabAddress, GROWTH_MARKET);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      if (prefetch) {
        // the confirm screen opens: the prefetch (busy-LP key resolve + snapshot) runs and settles BEFORE the click
        prewarmTradeSubmission(connection as never, programId, slabAddress, walletPk, { raw: GROWTH_MARKET, busyGuard: true });
        await vi.advanceTimersByTimeAsync(2_000);
      }
      chainCalls.n = 0;
      chainCalls.names = [];
      let atWallet: string[] | null = null;
      mocks.sendTxWaiting.mockImplementation(async (o: { preSignCheck?: () => Promise<void> }) => {
        await o.preSignCheck?.(); // the last thing before the wallet's signTransaction
        atWallet = [...chainCalls.names];
        return "sig";
      });
      const { result, unmount } = renderHook(() => useTrade(slabAddress));
      await act(async () => {
        const p = result.current.trade({
          lpIdx: 0, userIdx: 0, size: 1_000_000n,
          busyGuard: { confirmedBusyFeeBps: 1_000_000n, direction: "long", takerEffQ: 0n, sizeQ: 1_000n },
          confirmedFeeCap: true,
        } as never).then(() => {}, () => {});
        await vi.advanceTimersByTimeAsync(20_000);
        await p;
      });
      unmount();
      return { names: atWallet ?? [], walletReached: atWallet !== null };
    } finally {
      vi.useRealTimers();
    }
  }

  it("warm busy-LP key cache (prefetch done): exactly ONE chain RPC between the click and the wallet, the snapshot's getMultipleAccountsInfoAndContext", async () => {
    const r = await clickAndCount(true);
    expect(r.walletReached).toBe(true);
    expect(r.names).toEqual(["getMultipleAccountsInfoAndContext"]);
  });

  it("cold busy-LP key cache (no prefetch): exactly TWO chain RPCs, the LP resolve then the snapshot", async () => {
    const r = await clickAndCount(false);
    expect(r.walletReached).toBe(true);
    expect(r.names).toEqual(["resolveLpAccounts", "getMultipleAccountsInfoAndContext"]);
  });
});
