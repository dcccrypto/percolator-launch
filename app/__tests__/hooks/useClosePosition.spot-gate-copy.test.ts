/**
 * LT-1 r3 (council trader seat): the close modal's error line, end to end through the real useClosePosition + useTrade (harness from
 * useClosePosition.engine-stale-resend.test.ts). A second 150 (after the one silent retry) shows the CLOSE copy, never "Closing still works";
 * 104 on a close says the close was not sent (no "waiting" / "resumes shortly") and names the pool only on a pinned market.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";

const FX = join(__dirname, "..", "fixtures");
// v2.2 (VERSION 19) fixtures, so this runs with the flag on in every mode: a captured one-slot market and a captured flat 10,603 B portfolio
// whose leg bytes are patched (same leg offsets as v18: active 356, side 369, basis 370).
const MARKET_FX = JSON.parse(readFileSync(join(FX, "v22-market-single-asset-SOL.json"), "utf8"));
const PORTFOLIO_FX = JSON.parse(readFileSync(join(FX, "v22-flat-winner-portfolio-2026-10-11.json"), "utf8"));
const MARKET = new Uint8Array(Buffer.from(MARKET_FX.dataBase64, "base64"));
const BASE = Buffer.from(liftV22Portfolio(new Uint8Array(Buffer.from(PORTFOLIO_FX.b64, "base64")))); // recorded pre-#299: lifted to disc 20
const OWNER = new PublicKey(PORTFOLIO_FX.owner);
const SLAB = new PublicKey(MARKET_FX.market);
const PROGRAM = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"); // v2.2 fresh-ID wrapper

const LEG_ACTIVE = 356;
const LEG_SIDE = 369;
const LEG_BASIS = 370;
function portfolio(o: { side: 0 | 1; basis: bigint; active?: boolean }): Buffer {
  const d = Buffer.from(BASE);
  SLAB.toBuffer().copy(d, 16);
  d[LEG_ACTIVE] = o.active === false ? 0 : 1;
  d[LEG_SIDE] = o.side;
  d.writeBigUInt64LE(o.basis, LEG_BASIS);
  return d;
}

// Deterministic, ordered pubkeys: SHORT_PK < LONG_PK < FLAT_PK in base58 order.
const sortedKeys = Array.from({ length: 3 }, (_, i) => Keypair.fromSeed(new Uint8Array(32).fill(i + 1)).publicKey)
  .sort((a, b) => a.toBase58().localeCompare(b.toBase58()));
const [SHORT_PK, LONG_PK, FLAT_PK] = sortedKeys;
const SHORT_BASIS = 10_000_000n;
const LONG_BASIS = 40_000_000n;

const chain = new Map<string, { owner: PublicKey; data: Buffer }>();
const sent: Array<{ instructions: Array<{ keys: Array<{ pubkey: PublicKey }>; data: Buffer }> }> = [];
const tradeIxParams: Array<{ accountA: PublicKey; size: bigint }> = [];

const mocks = vi.hoisted(() => ({ withdraw: vi.fn(), sweepReads: vi.fn(), script: [] as Array<() => void>, toast: vi.fn(), statuses: new Map<string, { err: unknown; confirmationStatus: string } | null>(), ambiguous: vi.fn(async (): Promise<string> => "not-landed") }));

const getAccountInfo = vi.fn(async (pk: PublicKey) => {
  if (pk.equals(SLAB)) return { data: Buffer.from(MARKET), owner: PROGRAM };
  return chain.get(pk.toBase58()) ?? null;
});
const getProgramAccounts = vi.fn(async () => {
  // What the OLD resolution scanned: every account this wallet owns on the market.
  return [...chain.entries()]
    .filter(([, v]) => v.owner.equals(PROGRAM))
    .map(([k, v]) => ({ pubkey: new PublicKey(k), account: { data: v.data } }));
});
const getSignatureStatuses = vi.fn(async (sigs: string[]) => ({ value: sigs.map((sg) => mocks.statuses.get(sg) ?? null) }));
const connection = { getAccountInfo, getProgramAccounts, getMultipleAccountsInfo: vi.fn(async () => []), getSignatureStatuses };

vi.mock("@/hooks/useWalletCompat", () => ({
  useConnectionCompat: () => ({ connection }),
  useWalletCompat: () => ({ publicKey: OWNER, connected: true, signTransaction: vi.fn() }),
}));
// The canonical account the market shows by default (lowest pubkey) is the SHORT.
vi.mock("@/hooks/useUserAccount", () => ({
  useUserAccount: () => ({ idx: 0, pubkey: SHORT_PK, account: { positionSize: -SHORT_BASIS } }),
}));
vi.mock("@/hooks/useToast", async (orig) => ({ ...((await orig()) as Record<string, unknown>), useOptionalToast: () => mocks.toast }));
vi.mock("@/hooks/useMarketHealth", () => ({ useSingleMarketHealth: () => null }));
vi.mock("@/hooks/useWithdraw", () => ({ useWithdraw: () => ({ withdraw: mocks.withdraw }) }));
vi.mock("@/components/providers/SlabProvider", () => ({
  useSlabState: () => ({
    accounts: [],
    raw: MARKET,
    programId: PROGRAM,
    config: {
      oracleAuthority: PublicKey.default,
      indexFeedId: PublicKey.default,
      authorityPriceE6: 1_000_000n,
      collateralMint: PublicKey.default,
    },
    wrapperConfigV17: { oracleMode: 0 },
    refresh: vi.fn(),
    slabAddress: SLAB.toBase58(),
  }),
}));
vi.mock("@/lib/priceStore/priceStore", () => ({
  getLivePriceSnapshot: () => ({ priceE6: 1_000_000n, priceUsd: 1, price: 1 }),
}));
vi.mock("@/lib/portfolio-invalidation", () => ({ invalidatePortfolio: vi.fn() }));
vi.mock("@/lib/matcherCaps", () => ({ getMatcherCaps: vi.fn(async () => null), getLpInventoryState: vi.fn(async () => null) }));
vi.mock("@/lib/position-change", () => ({
  readBeforeTrade: vi.fn(async () => 0n),
  readBeforeTradeFull: vi.fn(async () => ({ q: 0n, funding: null })),
  measurePositionChange: vi.fn(async () => ({ beforeQ: 0n, afterQ: 0n })),
  recordPositionChange: vi.fn(),
}));
vi.mock("@/lib/close-sweep", () => ({
  SWEEP_COPY: { prompt: () => "p", done: () => "d", kept: () => "k" },
  readSweepableCapital: async (p: { read: () => Promise<unknown> }) => {
    mocks.sweepReads(await p.read());
    return 5n;
  },
}));
vi.mock("@/lib/taker-crank", () => ({ planTakerCrank: vi.fn(async () => "none") }));
vi.mock("@/lib/tx", () => ({
  sendTx: vi.fn(),
  sendTxWaiting: vi.fn(async (a: (typeof sent)[number]) => {
    sent.push(a);
    // The program: a close sent at an already-flat position is not a close (here it would be refused 19; on chain it could open the other side).
    const live = chain.get(LONG_PK.toBase58());
    const flat = !live || live.data[LEG_ACTIVE] === 0 || live.data.readBigUInt64LE(LEG_BASIS) === 0n;
    mocks.script.shift()?.();
    if (flat) throw new Error(STALE);
    return "SIG-" + sent.length;
  }),
  prewarmTxLanding: vi.fn(),
  awaitAmbiguousOutcome: (...a: unknown[]) => mocks.ambiguous(...a),
  simulateForGate: vi.fn(),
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
}));
vi.mock("@/lib/programAllowlist", () => ({
  isKnownProgram: () => true,
  assertKnownProgram: () => {},
  assertCanonicalMatcher: () => {},
}));
vi.mock("@/lib/oraclePrice", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  detectOracleMode: () => "admin",
  resolveMarketPriceE6: () => 1_000_000n,
}));
vi.mock("@/lib/trade-ix", async (orig) => {
  const actual = (await orig()) as { buildTradeIxs: (p: { accountA: PublicKey; size: bigint }) => unknown };
  return {
    ...actual,
    buildTradeIxs: (p: { accountA: PublicKey; size: bigint }) => {
      tradeIxParams.push({ accountA: p.accountA, size: p.size });
      return actual.buildTradeIxs(p);
    },
  };
});

import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { useClosePosition } from "@/hooks/useClosePosition";
import { TARGET_COPY } from "@/lib/portfolio-target";

function seed(accts: Record<string, { data: Buffer; owner?: PublicKey }>) {
  chain.clear();
  for (const [k, v] of Object.entries(accts)) chain.set(k, { owner: v.owner ?? PROGRAM, data: v.data });
}
function seedTwoOwned() {
  seed({
    [SHORT_PK.toBase58()]: { data: portfolio({ side: 1, basis: SHORT_BASIS }) },
    [LONG_PK.toBase58()]: { data: portfolio({ side: 0, basis: LONG_BASIS }) },
    [FLAT_PK.toBase58()]: { data: portfolio({ side: 0, basis: 0n, active: false }) },
  });
}

async function close(percent: number, opts?: Parameters<ReturnType<typeof useClosePosition>["closePosition"]>[1]) {
  const { result } = renderHook(() => useClosePosition(SLAB.toBase58()));
  let r: unknown = null;
  let thrown: unknown = null;
  await act(async () => {
    try {
      r = await result.current.closePosition(percent, opts);
    } catch (e) {
      thrown = e;
    }
  });
  return { r, thrown, error: result.current.error };
}
const tradeKeysOfLastSend = () => {
  const ixs = sent[sent.length - 1].instructions;
  return ixs[ixs.length - 1].keys.map((k) => k.pubkey.toBase58());
};

beforeEach(() => {
  sent.length = 0;
  tradeIxParams.length = 0;
  mocks.withdraw.mockReset();
  mocks.withdraw.mockResolvedValue("WD");
  mocks.sweepReads.mockReset();
  getAccountInfo.mockClear();
  getProgramAccounts.mockClear();
  seedTwoOwned();
});


import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __setUnknownLotExpForTest } from "@/lib/v22/lot-registry";
import { liftV22Portfolio } from "../helpers/portfolio-disc20";

const STALE = `Transaction failed: {"InstructionError":[1,{"Custom":19}]}`;
const SIG1 = "5".repeat(88); // a base58 signature shape
const TIMEOUT = `Confirmation timeout (60s) \u2014 tx may still land. Check explorer: ${SIG1}`;
const BLOCKHASH = "Blockhash not found";
const longPortfolio = (basis: bigint) => portfolio({ side: 0, basis });
const flatPortfolio = () => portfolio({ side: 0, basis: 0n, active: false });
const setChain = (data: Buffer) => chain.set(LONG_PK.toBase58(), { owner: PROGRAM, data });

beforeEach(() => {
  __setDevnetV22ForTest(true);
  __setUnknownLotExpForTest(0);
  sent.length = 0;
  tradeIxParams.length = 0;
  mocks.script.length = 0;
  mocks.statuses.clear();
  mocks.toast.mockReset();
  getSignatureStatuses.mockClear();
  mocks.withdraw.mockReset();
  mocks.withdraw.mockResolvedValue("WD");
  mocks.sweepReads.mockReset();
  chain.clear();
  setChain(longPortfolio(LONG_BASIS));
});

const failCode = (c: number) => `Transaction failed: {"InstructionError":[1,{"Custom":${c}}]}\nProgram ${resolveDevnetProgramIds().wrapper} failed: custom program error: 0x${c.toString(16)}`;
const throwCode = (c: number) => () => { throw new Error(failCode(c)); };
const CLOSE_150 = "Couldn't check this close against the market's reference pool. Please retry in a moment.";

describe("150 on a close", () => {
  it("one silent retry, then a second 150 renders the close copy (modal error), never 'Closing still works'", async () => {
    mocks.script.push(throwCode(150), throwCode(150));
    const { thrown, error } = await close(100, { portfolioPk: LONG_PK });
    expect(thrown).not.toBeNull();
    expect(sent).toHaveLength(2);
    expect(error).toBe(CLOSE_150);
    expect(error).not.toMatch(/Closing still works|Opening is paused|Refreshing and retrying/i);
  });
});

describe("104 on a close", () => {
  it("is not sent again, and the line says so: no 'waiting' / 'resumes shortly'; a band market with no pin never mentions the pool", async () => {
    mocks.script.push(throwCode(104));
    const { thrown, error } = await close(100, { portfolioPk: LONG_PK });
    expect(thrown).not.toBeNull();
    expect(sent).toHaveLength(1);
    expect(error).toMatch(/this close was not sent/);
    expect(error).not.toMatch(/waiting|resumes shortly/i);
    expect(error).not.toMatch(/pool/i);
  });
});
