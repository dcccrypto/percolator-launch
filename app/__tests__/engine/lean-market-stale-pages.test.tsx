// @vitest-environment happy-dom
/**
 * ui-polish-1223: a market with no live price (oracle older than its maxStaleness) used to show "Trading" with an enabled ticket on /markets,
 * the home page and /trade, and the order then failed with "oracle price too old". Now it is Paused, listed after the live ones,
 * kept out of the home list and the trade picker, and /trade says why in one line.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { isMarketStale, slotsAge, staleLine } from "@/lib/engine/addons/views/market-stale";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey;
const K = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const unset = tradingStateOf({ cfg: null, lpEquity: 0n, rx: null });
const mk = (n: number, nowSlot: bigint, trading = ready, oi = 0n): MarketItem => ({
  address: K(n), label: `M${n}`, asset: "BTC", markPrice: 100n * U, funding: fundingView(relay, fm, nowSlot), relayCfg: PublicKey.default, limits: null,
  limitsInput: { ...fixtureLimits, market: { ...fixtureLimits.market, oiLong: oi, oiShort: oi } },
  riskCfg: PublicKey.default, position: null, nowSlot, creator: other, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n },
});
const FRESH = 1040n, STALE = 1000n + 600n + 1n;
const state: { items: MarketItem[]; wallet: PublicKey | null; servers: boolean } = { items: [], wallet: null, servers: false };

vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: state.wallet, connected: !!state.wallet }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/LeanAppProvider")>();
  return {
    ...real,
    useLeanAppFaucet: () => ({ enabled: false, checked: true, busy: false, msg: null, claim: async () => {} }),
    useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
    // what the real provider hands out: the items after withStaleMarkets
    useLeanMarkets: () => ({ items: real.withStaleMarkets(state.items), busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
    useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, account: null }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions"), AccountPanel: Stub("stub-account") };
});

vi.mock("@/components/lean/addons/SeatTicket", async (orig) => ({ ...(await orig<typeof import("@/components/lean/addons/SeatTicket")>()), SeatTicket: () => null, SeatMoney: () => null }));
vi.mock("@/hooks/lean/addons/useSeat", async (orig) => {
  const real = await orig<typeof import("@/hooks/lean/addons/useSeat")>();
  return { ...real, useSeat: (...a: Parameters<typeof real.useSeat>) => { const d = real.useSeat(...a); return state.servers ? { ...d, lane: { ...d.lane, away: false } } : d; } };
});

import { statusOf } from "@/components/lean/app/shared";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import LeanHomeMarkets from "@/components/lean/app/pages/LeanHomeMarkets";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(() => { cleanup(); state.wallet = null; state.servers = false; });

describe("isMarketStale", () => {
  it("a market whose orders go to the price servers is paused at the same age: an order does not move the price on chain, and the program refuses it (106, seen on the local chain)", () => {
    expect(isMarketStale({ ...mk(1, STALE), bySeat: true })).toBe(true);
    expect(withStaleMarkets([{ ...mk(1, STALE), bySeat: true }])![0].halted).toBe(true);
  });
  it("is true only past maxStaleness on a relay-funded active market", () => {
    expect(isMarketStale(mk(1, FRESH))).toBe(false);
    expect(isMarketStale(mk(1, 1600n))).toBe(false); // exactly at the limit still trades
    expect(isMarketStale(mk(1, STALE))).toBe(true);
    expect(isMarketStale({ ...mk(1, STALE), status: 1 })).toBe(false); // ended: its own status
    expect(isMarketStale({ ...mk(1, STALE), funding: { kind: "none", rule: "" } })).toBe(false); // unknown age: nothing claimed
  });
  it("says the age the way a person reads it", () => {
    expect(slotsAge(100n)).toBe("40 s");
    expect(slotsAge(1500n)).toBe("10 min");
    expect(slotsAge(245_000n)).toBe("27 h");
    expect(staleLine(mk(1, 245_000n + 1000n))).toContain("27 h ago");
    expect(staleLine(mk(1, STALE))).toContain("a close may be refused too");
  });
});

describe("withStaleMarkets", () => {
  it("marks a stale market closes-only and lists live-price markets first", () => {
    const out = withStaleMarkets([mk(1, STALE), mk(2, FRESH), mk(3, STALE), mk(4, FRESH)])!;
    expect(out.map((x) => x.label)).toEqual(["M2", "M4", "M1", "M3"]);
    expect(out.map((x) => !!x.halted)).toEqual([false, false, true, true]);
  });
});

describe("pages", () => {
  it("/markets: Trading lists live-price markets, Paused lists the rest with the reason; counts agree", () => {
    state.items = [mk(1, STALE), mk(2, FRESH), mk(3, FRESH, unset)];
    render(<LeanMarkets />);
    expect(screen.getByTestId("lean-markets-filter-live").textContent).toContain("Trading 1");
    expect(screen.getByTestId("lean-markets-filter-paused").textContent).toContain("Closes only 1");
    expect(screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market"))).toEqual([K(2).toBase58()]);
    fireEvent.click(screen.getByTestId("lean-markets-filter-paused"));
    expect(screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market"))).toEqual([K(1).toBase58()]);
    expect(screen.getByTestId("market-status").textContent).toBe("Paused");
    expect(screen.getByTestId("lean-markets-paused-note").textContent).toContain("no live price");
  });
  it("home: shows the live-price markets only, and the paused ones only when nothing else is trading", () => {
    state.items = [mk(1, STALE), mk(2, FRESH)];
    const a = render(<LeanHomeMarkets />);
    expect(screen.getAllByTestId("lean-market-row").length).toBe(1);
    a.unmount();
    state.items = [mk(1, STALE)];
    render(<LeanHomeMarkets />);
    expect(screen.getAllByTestId("lean-market-row").length).toBe(1);
    expect(screen.getByTestId("market-status").textContent).toBe("Paused");
  });
  it("home: a token stands there once, with its deepest market; one you hold a position in is never put away", () => {
    const of = (n: number, lpEquity: bigint, over: object = {}) => { const it = mk(n, FRESH); return { ...it, ...over, mint: "NEETmint", limitsInput: { ...(it as { limitsInput?: object }).limitsInput, lpEquity } } as unknown as ReturnType<typeof mk>; };
    const seen = () => screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market"));
    state.items = [of(1, 10n), of(2, 500n), mk(3, FRESH)]; const a = render(<LeanHomeMarkets />); expect(seen().sort()).toEqual([K(2), K(3)].map((x) => x.toBase58()).sort()); a.unmount();
    state.items = [of(1, 10n, { position: { side: "long", notional: 5n * U } }), of(2, 500n)]; render(<LeanHomeMarkets />); expect(seen()).toHaveLength(2);
  });
  it("/trade: an old price is said once over the chart, though the age and the feed's own check both know it", () => {
    state.items = [{ ...mk(1, STALE), priceCheck: "old" }]; render(<LeanTrade market={K(1).toBase58()} />);
    expect(screen.getByTestId("lean-paused").textContent).toContain("No live price"); expect(screen.queryByTestId("lean-price-warning")).toBeNull(); expect(screen.queryByTestId("market-warning")).toBeNull();
  });
  it("/trade: a stale market says why in one line and blocks opens; the picker lists live-price markets and the one on screen only", () => {
    state.items = [mk(1, STALE), mk(2, FRESH), mk(3, FRESH, unset), mk(4, STALE)];
    state.items[2] = { ...state.items[2], creator: Keypair.generate().publicKey }; // not mine
    state.items[0] = { ...state.items[0], creator: Keypair.generate().publicKey };
    render(<LeanTrade market={K(1).toBase58()} />);
    expect(screen.getByTestId("lean-paused").textContent).toContain("No live price");
    expect(screen.queryByTestId("lean-halted")).toBeNull();
    expect(screen.queryByTestId("lean-stale")).toBeNull();
    fireEvent.click(screen.getByTestId("lean-market-select-open"));
    const opts = Array.from(screen.getByTestId("lean-market-select").querySelectorAll("[data-testid=lean-market-option]")).map((o) => o.getAttribute("data-value"));
    expect(new Set(opts)).toEqual(new Set([K(1).toBase58(), K(2).toBase58()]));
  });
  it("/trade: a price that is minutes old is said above the page, but not where orders go to the price servers: the ticket says when it stops an opening, and a line up here would go in the middle of a press and move the buttons", () => {
    const quiet = mk(1, FRESH), aged = { ...quiet, funding: { ...quiet.funding, dtSlots: 900n, maxStalenessSlots: 4_500n } as MarketItem["funding"] };
    const said = (x: MarketItem) => { state.items = [x]; const r = render(<LeanTrade market={K(1).toBase58()} />), n = screen.queryByTestId("lean-stale"); r.unmount(); return !!n; };
    expect(said(aged)).toBe(true);
    expect(said({ ...aged, bySeat: true })).toBe(true); // no server answers
    state.servers = true;
    expect(said({ ...aged, bySeat: true })).toBe(false);
    expect(said(aged)).toBe(true);
  });
  it("/trade picker also keeps a paused market the wallet holds a position in and a setting-up market the wallet created", () => {
    state.wallet = me;
    const held = { ...mk(4, STALE), position: { side: "long" as const, notional: 5n * U }, creator: Keypair.generate().publicKey };
    const mine = { ...mk(3, FRESH, unset), creator: me };
    const theirs = { ...mk(5, FRESH, unset), creator: Keypair.generate().publicKey };
    state.items = [mk(1, STALE), mk(2, FRESH), mine, held, theirs];
    render(<LeanTrade market={K(2).toBase58()} />);
    fireEvent.click(screen.getByTestId("lean-market-select-open"));
    const opts = Array.from(screen.getByTestId("lean-market-select").querySelectorAll("[data-testid=lean-market-option]")).map((o) => o.getAttribute("data-value"));
    expect(new Set(opts)).toEqual(new Set([K(2).toBase58(), K(3).toBase58(), K(4).toBase58()]));
  });
  it("official markets come first in the deployment's order, then the line Launched by users, whatever is traded on those", () => {
    state.items = [mk(1, FRESH), { ...mk(2, FRESH), official: true }, { ...mk(3, FRESH), official: true }, mk(4, FRESH)];
    render(<LeanMarkets />);
    const rows = Array.from(screen.getByTestId("lean-markets-table").querySelectorAll("[data-testid=lean-market-row],[data-testid=lean-markets-users]")).map((e) => e.getAttribute("data-market") ?? "users");
    expect(rows.slice(0, 3)).toEqual([K(2).toBase58(), K(3).toBase58(), "users"]);
    expect(new Set(rows.slice(3))).toEqual(new Set([K(1).toBase58(), K(4).toBase58()]));
  });
  it("an official market that does not trade right now still stands above the line Launched by users", () => {
    state.items = [mk(1, FRESH), { ...mk(2, FRESH, unset), official: true }, { ...mk(3, FRESH), official: true }];
    render(<LeanMarkets />);
    fireEvent.click(screen.getByTestId("lean-markets-filter-all"));
    const rows = Array.from(screen.getByTestId("lean-markets-table").querySelectorAll("[data-testid=lean-market-row],[data-testid=lean-markets-users]")).map((e) => e.getAttribute("data-market") ?? "users");
    expect(new Set(rows.slice(0, 2))).toEqual(new Set([K(2).toBase58(), K(3).toBase58()]));
    expect(rows.slice(2)).toEqual(["users", K(1).toBase58()]);
  });
  it("a paused market the wallet holds a position in stays under Trading on /markets and on home", () => {
    const held = { ...mk(4, STALE), position: { side: "short" as const, notional: 5n * U } };
    state.items = [mk(1, STALE), mk(2, FRESH), held];
    const a = render(<LeanMarkets />);
    expect(screen.getByTestId("lean-markets-filter-live").textContent).toContain("Trading 2");
    expect(screen.getByTestId("lean-markets-filter-paused").textContent).toContain("Closes only 1");
    a.unmount();
    render(<LeanHomeMarkets />);
    expect(screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market"))).toEqual([K(4).toBase58(), K(2).toBase58()]);
  });
  it("a market that only closes is not counted as trading, held or not; with nothing that trades the page opens on all of them", () => {
    state.items = [{ ...mk(1, FRESH), unlisted: true, position: { side: "long" as const, notional: 5n * U } }, { ...mk(2, FRESH), halted: true }];
    render(<LeanMarkets />);
    expect(screen.getByTestId("lean-markets-filter-live").textContent).toBe("Trading 0");
    expect(screen.getByTestId("lean-markets-filter-paused").textContent).toBe("Closes only 2");
    expect(screen.getAllByTestId("lean-market-row")).toHaveLength(2);
  });
  it("/trade with no market in the address opens on one with a live price", () => {
    state.items = [mk(1, STALE), mk(2, FRESH)];
    render(<LeanTrade />);
    expect(screen.queryByTestId("lean-paused")).toBeNull();
    expect(screen.getByTestId("lean-market-select").getAttribute("data-value")).toBe(K(2).toBase58());
  });
});

describe("the start page under its list (F38)", () => {
  const FREE = Keypair.generate().publicKey.toBase58(), TAKEN = Keypair.generate().publicKey.toBase58();
  const tok = (mint: string, symbol: string) => ({ mint, symbol, name: symbol, icon: null, decimals: 6, priceUsd: 0.5, liquidityUsd: 80_000, holders: 1, ageHours: 100, check: { status: "ok", tier: "thin", flags: [], reasons: [] } });
  const open = (onboard: boolean) => render(<SWRConfig value={{ provider: () => new Map() }}><LeanHomeMarkets onboard={onboard} /></SWRConfig>);
  it("trending tokens without a market, each with Launch; one that has a market is not offered; the portfolio's short list has no such block", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes("qualifying") ? { results: [tok(FREE, "FREE"), tok(TAKEN, "TAKEN")] } : {}))));
    try {
      state.items = [{ ...mk(1, FRESH), mint: TAKEN }];
      open(true);
      const link = await screen.findByTestId(`start-token-${FREE}`);
      expect(link.textContent).toBe("Launch"); expect(link.getAttribute("href")).toBe(`/create?mint=${FREE}`); expect(screen.queryByTestId(`trending-${TAKEN}`)).toBeNull();
      cleanup(); open(false); await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByTestId("start-qualifying")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("status badge words", () => {
  it("no live price reads Paused; a market the operator halted (fresh price) still reads Closes only", () => {
    state.items = [mk(1, FRESH)];
    state.items[0] = { ...state.items[0], halted: true };
    render(<LeanHomeMarkets />);
    expect(screen.getByTestId("market-status").textContent).toBe("Closes only");
  });
  it("a market whose liquidity was all taken out reads No liquidity, not Setting up", () => {
    const base = mk(1, FRESH);
    const words = (stage: "no-risk" | "no-liquidity") => statusOf({ ...base, trading: { stage, lpEquity: 0n, lpAuth: null } }).text;
    expect([words("no-liquidity"), words("no-risk")]).toEqual(["Empty vault", "Setting up"]);
  });
});
