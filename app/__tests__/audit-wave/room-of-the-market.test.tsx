// @vitest-environment happy-dom
/**
 * The market's own cap (Core `maxOi`, fixed at launch) can be smaller than what the pool could take: a small token has $200 a side. The order box and the list said so;
 * the creator's page, the statistics and the lines about the market showed the pool's room alone, which the program refuses (114).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const m = vi.hoisted(() => ({ items: [] as unknown[], wallet: null as unknown, has: null as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: { ctx: null, caps: {} }, adapter: {}, error: null, info: { quoteDecimals: 6 } }),
  useLeanAccount: () => ({ wallet: m.wallet, tokenBalance: m.has, actions: { busy: null }, refresh: async () => {} }),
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
import { fireEvent } from "@testing-library/react";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, P = fixtureLimits.market.markPrice;
interface Core { maxOi: bigint; oiLong: bigint; oiShort: bigint }
/** what users hold and the pool against them, as the chain has it: both sides are equally large */
const whole = (c: Core): Core => ({ ...c, oiLong: c.oiLong > c.oiShort ? c.oiLong : c.oiShort, oiShort: c.oiLong > c.oiShort ? c.oiLong : c.oiShort });
/** the pool could take 1,000 more on each side; the market was launched for 100 contracts a side, and users hold 40 long already */
const small = (core: Core = { maxOi: 100n * U, oiLong: 40n * U, oiShort: 0n }): MarketItem => ({
  address: key(), label: "PENGU", asset: "PENGU", markPrice: P, limitsInput: { ...fixtureLimits, lpSigned: core.oiShort - core.oiLong }, coreState: { ...fixtureLimits.market, ...whole(core) }, riskCfg: key(), position: null, status: 0,
  limits: { ...limitsView(fixtureLimits), spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, usersLong: 40n * U, usersShort: 0n, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, funding: { kind: "none" },
}) as unknown as MarketItem;

afterEach(() => { cleanup(); m.items = []; });

describe("the room of a market whose own cap is smaller than its pool's", () => {
  it("the statistics say what the market still takes", () => {
    const x = small(); m.items = [x]; render(<LeanAnalytics market={x.address.toBase58()} />);
    const said = `${screen.getByTestId("lean-analytics-room").textContent!} ${screen.getByTestId("lean-analytics-room-short").textContent!}`; expect(said).toContain("60"); expect(said).toContain("100"); expect(said).not.toContain("1,000");
  });
  it("so do the lines about the market", () => {
    render(<MarketInfo it={small()} m={{ busy: null } as never} />);
    const usd = (contracts: bigint) => `$${Math.round(Number(contracts * P) / 1e6).toLocaleString("en-US")}`;
    const said = screen.getByTestId("info-room").textContent!; expect(said).toContain(`Long up to ${usd(60n)} more`); expect(said).toContain(`short up to ${usd(100n)} more`);
  });
  it("one sum for every page, and the order box's: the smaller of both, never below zero, and the pool's where the market has no cap or was not read", () => {
    const rooms = (it: MarketItem) => { const v = withinCore(it.limits!, it); return [v.roomBuy, v.roomSell]; };
    expect(rooms(small())).toEqual([60n * U, 100n * U]);
    expect(rooms(small({ maxOi: 100n * U, oiLong: 100n * U, oiShort: 0n }))).toEqual([0n, 100n * U]);
    expect(rooms(small({ maxOi: 9_000n * U, oiLong: 0n, oiShort: 0n }))).toEqual([1_000n * U, 1_000n * U]);
    expect(rooms(small({ maxOi: 0n, oiLong: 0n, oiShort: 0n }))).toEqual([1_000n * U, 1_000n * U]);
    const x = small(); (x as { coreState?: unknown }).coreState = undefined; expect(rooms(x)).toEqual([1_000n * U, 1_000n * U]);
    expect(poolSide(small(), { prices: [], capUsd: null }, true).room).toBe((60n * U * P) / U);
  });
});

describe("a side that is full", () => {
  const lane = { prices: [], capUsd: null }, mint = "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", of = (core: Core, o: object = {}): MarketItem => ({ ...small(core), mint, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
  const full = () => of({ maxOi: 100n * U, oiLong: 100n * U, oiShort: 0n }), some = () => of({ maxOi: 100n * U, oiLong: 60n * U, oiShort: 0n }), empty = () => of({ maxOi: 100n * U, oiLong: 0n, oiShort: 0n });
  it("names the market of the same token with the most room on that side; none for the side that has room", () => {
    const it_ = full(), best = empty(), all = [it_, some(), best]; expect(roomElsewhere(it_, all, lane, true)?.address.toBase58()).toBe(best.address.toBase58()); expect(roomElsewhere(it_, all, lane, false)).toBeNull();
  });
  it("counts what the price servers let this market hold now", () => { const it_ = some(), other = empty(); expect(roomElsewhere(it_, [it_, other], lane, true)).toBeNull(); expect(roomElsewhere(it_, [it_, other], { prices: [], capUsd: 1n }, true)?.address.toBase58()).toBe(other.address.toBase58()); });
  it("never another token, one that has ended or one that is full too", () => { const it_ = full(); expect(roomElsewhere(it_, [it_, { ...empty(), mint: key().toBase58() }, { ...empty(), status: 2 } as MarketItem, full()], lane, true)).toBeNull(); });
});

describe("the order box on a side that is full", () => {
  beforeEach(() => { m.wallet = key(); m.has = 5_000n * U; }); afterEach(() => { m.wallet = null; m.has = null; __forgetTypedForTest(); });
  const text = (id: string) => screen.queryByTestId(id)?.textContent ?? "", me = key(), usd = (v: bigint) => (v * U * U) / P;
  const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true, ...o }) as unknown as SeatDesk;
  const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
  it("room for $3 where the smallest order is $5: full, at the slider and at the button", () => {
    render(<SeatTicket it={small({ maxOi: usd(3n), oiLong: 0n, oiShort: 0n })} d={desk()} buys setBuys={() => {}} />); type("seat-money", "20");
    expect(text("seat-stop")).toMatch(/^This side of the market is full right now\./); expect(text("seat-ticket")).not.toMatch(/can only take|little money/); expect(text("seat-submit")).toContain("No room to long now");
  });
  it("a long turned round into a full side: no figure, and the way on is said", () => {
    const view = { address: me, seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: me }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "long", size: usd(100n), notional: 100n * U, pnl: 0n, health: null }] }, core: null, slot: 1000n, at: Date.now() };
    render(<SeatTicket it={small({ maxOi: usd(1_000n), oiLong: usd(100n), oiShort: usd(1_000n) })} d={desk({ view })} buys={false} setBuys={() => {}} />); type("seat-size-input", "200");
    expect(text("seat-stop")).toBe("You cannot turn round now. Close first."); expect(text("seat-submit")).toContain("Not possible right now"); expect(screen.queryByTestId("seat-room")).toBeNull();
  });
});
