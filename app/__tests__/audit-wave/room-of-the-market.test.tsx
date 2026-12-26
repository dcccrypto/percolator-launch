// @vitest-environment happy-dom
/**
 * The market's own cap (Core `maxOi`, fixed at launch) can be smaller than what the pool could take: a small token has $200 a side. The order box and the list said so;
 * the creator's page, the statistics and the lines about the market showed the pool's room alone, which the program refuses (114).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const m = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: { ctx: null, caps: {} }, adapter: {}, error: null, info: { quoteDecimals: 6 } }),
  useLeanAccount: () => ({ wallet: null, tokenBalance: null, actions: { busy: null }, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: m.items, busy: null, lpResults: [], pressCount: 0, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false }),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: (m.items[0] as { address: { toBase58(): string } } | undefined)?.address.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/" }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerTrades: () => ({ rows: undefined, error: null, enabled: false }), useIndexerEvents: () => ({ rows: undefined, error: null, enabled: false }) }));

import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import { poolSide, roomElsewhere, withinCore } from "@/components/lean/addons/seat-ticket/pool";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, P = fixtureLimits.market.markPrice;
/** the pool could take 1,000 more on each side; the market was launched for 100 contracts a side, and 40 are long already */
const small = (core: object | undefined = { maxOi: 100n * U, oiLong: 40n * U, oiShort: 0n }): MarketItem => ({
  address: key(), label: "PENGU", asset: "PENGU", markPrice: P, limitsInput: fixtureLimits, coreState: core && { ...fixtureLimits.market, ...core }, riskCfg: key(), position: null, status: 0,
  limits: { ...limitsView(fixtureLimits), spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, usersLong: 40n * U, usersShort: 0n, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, funding: { kind: "none" },
}) as unknown as MarketItem;

afterEach(() => { cleanup(); m.items = []; });

describe("the room of a market whose own cap is smaller than its pool's", () => {
  it("the statistics say what the market still takes", () => {
    const x = small(); m.items = [x]; render(<LeanAnalytics market={x.address.toBase58()} />);
    const said = screen.getByTestId("lean-analytics-room").textContent!; expect(said).toContain("60"); expect(said).toContain("100"); expect(said).not.toContain("1,000");
  });
  it("so do the lines about the market", () => {
    render(<MarketInfo it={small()} m={{ busy: null } as never} />);
    const usd = (contracts: bigint) => `$${Math.round(Number(contracts * P) / 1e6).toLocaleString("en-US")}`;
    const said = screen.getByTestId("info-room").textContent!; expect(said).toContain(`Long up to ${usd(60n)} more`); expect(said).toContain(`short up to ${usd(100n)} more`);
  });
  it("one sum for every page, and the order box's: the smaller of both, never below zero, and the pool's where the market has no cap or was not read", () => {
    const rooms = (it: MarketItem) => { const v = withinCore(it.limits!, it); return [v.roomBuy, v.roomSell]; };
    expect(rooms(small())).toEqual([60n * U, 100n * U]);
    expect(rooms(small({ maxOi: 100n * U, oiLong: 140n * U, oiShort: 0n }))).toEqual([0n, 100n * U]);
    expect(rooms(small({ maxOi: 9_000n * U, oiLong: 0n, oiShort: 0n }))).toEqual([1_000n * U, 1_000n * U]);
    expect(rooms(small({ maxOi: 0n, oiLong: 0n, oiShort: 0n }))).toEqual([1_000n * U, 1_000n * U]);
    const x = small(); (x as { coreState?: unknown }).coreState = undefined; expect(rooms(x)).toEqual([1_000n * U, 1_000n * U]);
    expect(poolSide(small(), { prices: [], capUsd: null }, true).room).toBe((60n * U * P) / U);
  });
});

describe("a side that is full", () => {
  const lane = { prices: [], capUsd: null }, mint = "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", of = (core: object, o: object = {}): MarketItem => ({ ...small(core), mint, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
  const full = () => of({ maxOi: 100n * U, oiLong: 100n * U, oiShort: 0n }), some = () => of({ maxOi: 100n * U, oiLong: 60n * U, oiShort: 0n }), empty = () => of({ maxOi: 100n * U, oiLong: 0n, oiShort: 0n });
  it("names the market of the same token with the most room on that side; none for the side that has room", () => {
    const it_ = full(), best = empty(), all = [it_, some(), best]; expect(roomElsewhere(it_, all, lane, true)?.address.toBase58()).toBe(best.address.toBase58()); expect(roomElsewhere(it_, all, lane, false)).toBeNull();
  });
  it("counts what the price servers let this market hold now", () => { const it_ = some(), other = empty(); expect(roomElsewhere(it_, [it_, other], lane, true)).toBeNull(); expect(roomElsewhere(it_, [it_, other], { prices: [], capUsd: 1n }, true)?.address.toBase58()).toBe(other.address.toBase58()); });
  it("never another token, one that has ended or one that is full too", () => { const it_ = full(); expect(roomElsewhere(it_, [it_, { ...empty(), mint: key().toBase58() }, { ...empty(), status: 2 } as MarketItem, full()], lane, true)).toBeNull(); });
});
