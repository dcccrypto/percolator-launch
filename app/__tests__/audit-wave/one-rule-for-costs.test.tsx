// @vitest-environment happy-dom
/**
 * What a launched market may cost, on a token's own price or on a listed feed, is ONE rule (launcher/token-costs.ts). The opening, the list and the order each ask it, so a pool made without this app at a hostile spread is
 * neither listed nor traded here, and none can be opened here below 1% or above 3%.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mockState = vi.hoisted(() => ({
  wallet: null as null | { publicKey: PublicKey | null; signTransaction: (tx: any) => Promise<any> },
  lane: null as any,
  runPlan: vi.fn(),
  readSeatView: vi.fn(),
  readPool: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mockState.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mockState.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => mockState.readPool(...a), readSeatView: (...a: unknown[]) => mockState.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => mockState.lane }));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";

import { COSTS_MORE, POOL_COSTS, TOKEN_COSTS, costBlock, marketCostsMore, spreadProblem } from "@/lib/engine/addons/launcher/token-costs";
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { defaultDials, validateEnable } from "@/lib/engine/addons/views/enable";
import { TOKEN_TERMS } from "@/lib/engine/addons/token-launch";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const TERMS = { ...TOKEN_COSTS, fundingCfg: FUNDING_CFG }, POOL = { spreadBps: 100n, utilMaxBps: 200n };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

const token = { imBps: TOKEN_TERMS.imBps, mmBps: TOKEN_TERMS.mmBps, tradeFeeBps: TOKEN_TERMS.tradeFeeBps, maxMoveBps: 90n } as Parameters<typeof validateEnable>[0]["market"];
const problems = (spreadBps: bigint, utilMaxBps?: bigint, market = token) => {
  const dials = { ...defaultDials(market, k(), { spreadBps }), ...(utilMaxBps !== undefined ? { utilMaxBps } : {}) };
  return validateEnable({ market, dials, lpAmount: 10_000n * U, walletBalance: 10_000n * U }).map((r) => r.name);
};

function seatOn(spreadBps: bigint | null, more: object = {}) {
  const riskProg = k(), wallet = k(), cfg = k(), pool = { program: riskProg, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };
  const view = {
    address: deriveSeat(riskProg, cfg, wallet)[0],
    seat: { wallet, owner: wallet, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [], portfolio: k() },
    account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] }, slot: 100n, at: Date.now(),
  };
  mockState.readPool.mockResolvedValue({ pool, cfg: {} });
  mockState.readSeatView.mockResolvedValue(view);
  mockState.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  mockState.wallet = { publicKey: wallet, signTransaction: async (t) => t };
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program: riskProg }, orderServers: ["ws://x"] } } as never;
  const it_ = { riskCfg: cfg, bySeat: true, seat: view, asset: "PEPE", mint: k().toBase58(), limitsInput: spreadBps === null ? null : { cfg: { spreadBps, utilMaxBps: 200n }, market: TERMS }, ...more } as never;
  return renderHook(() => useSeat(ctx, it_, async () => {}), { wrapper: wrap });
}
const WISH = { buys: true, qty: U, worst: 101n * U, reduceOnly: false };

describe("one rule for what a token's market may cost", () => {
  beforeEach(() => { vi.clearAllMocks(); mockState.runPlan.mockRejectedValue(new Error("the wallet was asked")); });
  afterEach(() => cleanup());

  it("the rule: 1% to 3%, and at most 2% for crowding", () => {
    for (const x of [0n, 20n, 99n, 301n, 7_500n]) expect(spreadProblem(x), String(x)).not.toBeNull();
    for (const x of [100n, 200n, 300n]) expect(spreadProblem(x), String(x)).toBeNull();
    expect(marketCostsMore(TERMS, { spreadBps: POOL_COSTS.spreadBps, utilMaxBps: 200n })).toBe(false);
    expect(marketCostsMore(TERMS, { spreadBps: POOL_COSTS.spreadBps, utilMaxBps: 201n })).toBe(true);
  });

  it("each term of the market counts", () => {
    for (const key of Object.keys(TOKEN_COSTS) as (keyof typeof TOKEN_COSTS)[]) expect(marketCostsMore({ ...TERMS, [key]: TERMS[key] + 1n }, null), key).toBe(true);
    expect(marketCostsMore({ ...TERMS, fundingCfg: FUNDING_CFG + (1n << 32n) }, null)).toBe(true);
  });

  it("an order needs terms that were read, all of them; our own markets need none", () => {
    expect(costBlock(false, { market: TERMS, cfg: POOL })).toBeNull();
    for (const bad of [null, undefined, {}, { cfg: POOL }, { market: TERMS }, { market: { ...TERMS, liqFeeBps: undefined }, cfg: POOL }]) expect(costBlock(false, bad)).toMatch(/still loading/);
    expect(costBlock(false, { market: { ...TERMS, imBps: 9_000n }, cfg: POOL })).toBe(COSTS_MORE);
    expect(costBlock(true, null)).toBeNull();
  });

  it("opening: refused for a token's market, whatever form asked", () => {
    expect(problems(20n)).toContain("spreadOfToken");
    expect(problems(301n)).toContain("spreadOfToken");
    expect(problems(100n, 300n)).toContain("utilOfToken");
    expect(problems(100n)).toEqual([]);
    expect(problems(20n, undefined, { ...token, maxMoveBps: 80n })).not.toContain("spreadOfToken"); // a market on a listed feed has its own floor,
    expect(problems(301n, undefined, { ...token, maxMoveBps: 80n })).toContain("spreadOfToken"); // and the same ceiling
  });

  it("opening: what the box proposes for a token's market is allowed", () => {
    expect(defaultDials(token, k(), {}).spreadBps).toBe(100n);
  });

  it.each([["a spread of 75%", 7_500n, {}, COSTS_MORE], ["the same on a listed feed (no token of its own)", 7_500n, { mint: undefined }, COSTS_MORE],
    ["a margin of 90% on a listed feed", 100n, { mint: undefined, limitsInput: { cfg: POOL, market: { ...TERMS, imBps: 9_000n } } }, COSTS_MORE], ["terms that are not read yet", null, {}, /still loading/], ["a market that is not listed", 100n, { unlisted: true }, /./], ["a market whose pool one owner can empty", 100n, { held: true }, /may belong to one owner or a few/]] as const)("order: %s is not opened on, and nothing goes to the wallet", async (_n, spread, more, said) => {
    const { result } = seatOn(spread, more);
    await waitFor(() => expect(result.current.view).toBeTruthy());
    let ok = true;
    await act(async () => { ok = await result.current.trade(WISH, { amount: 50n * U }); });
    expect(ok).toBe(false);
    expect(result.current.status!.text).toMatch(typeof said === "string" ? new RegExp(said.slice(0, 40)) : said);
    expect(mockState.runPlan).not.toHaveBeenCalled();
  });

  it.each([["an allowed market", { ...WISH }, 100n, {}], ["one of our own, whatever its terms", { ...WISH }, 7_500n, { official: true }], ["a close on a dear one", { ...WISH, buys: false, reduceOnly: true }, 7_500n, {}], ["a close where one owner can empty the pool", { ...WISH, buys: false, reduceOnly: true }, 100n, { held: true }]])("order: %s goes on to the wallet", async (_n, wish, spread, more) => {
    const { result } = seatOn(spread, more);
    await waitFor(() => expect(result.current.view).toBeTruthy());
    await act(async () => { await result.current.trade(wish, { amount: 50n * U }); });
    expect(mockState.runPlan).toHaveBeenCalledTimes(1);
  });
});
