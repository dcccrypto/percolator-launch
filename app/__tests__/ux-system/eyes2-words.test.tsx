// @vitest-environment happy-dom
/** The words and the layout that the second walk of 26 Dec found wrong (ux-eyes2): one row a finding. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";

const m = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], history: false }));
const app = { addons: { ctx: { conn: {}, dep: { risk: { program: null } }, lean: { deployment: { programs: { percolator: null } } } }, caps: {} }, adapter: {}, error: null, info: { quoteDecimals: 6 } };
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => app, useLeanAccount: () => ({ wallet: m.wallet, tokenBalance: 5_000_000_000n, actions: { busy: null }, refresh: async () => {} }), useLeanMarkets: () => ({ items: m.items, busy: null, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/portfolio" }));
vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => ({ view: undefined, readError: null, busy: null, status: null, mayTrade: true }) }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerTrades: () => ({ rows: undefined, error: null, enabled: m.history }), useIndexerEvents: () => ({ rows: undefined, error: null, enabled: m.history }) }));
vi.mock("@/components/lean/addons/ClosedSeats", () => ({ ClosedSeats: () => null, useLeft: () => ({ data: { left: [], unread: 0 } }) }));
vi.mock("@/components/lean/addons/BufferPanel", () => ({ useBuffers: () => ({ data: { rows: [], unread: 0 } }) }));
vi.mock("@/components/lean/addons/CreatorEarnings", async (real) => ({ ...(await real<object>()), useEarnings: () => ({ data: new Map() }) }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "PENGU", per: 1n, mint: null }) }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (real) => ({ ...(await real<object>()), useLivePrices: () => (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "none" }) }));
vi.mock("@/lib/engine/addons/seat/way-out", async (real) => ({ ...(await real<object>()), waysHere: () => ({ steps: ["take"] }) }));
const closed = vi.hoisted(() => vi.fn(async () => ({ sig: "SIG", broke: false, px: 3_303n, qty: 0n })));
vi.mock("@/lib/engine/addons/seat/entry", async (real) => ({ ...(await real<object>()), closedUnder: closed }));

import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { positionCols } from "@/components/lean/app/terminal/Positions";
import { Positions } from "@/components/lean/app/pages/portfolio/Positions";
import OwnerNotices from "@/components/lean/app/OwnerNotices";
import { SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { Liquidations } from "@/components/lean/app/terminal/Trades";
import { fundingText, type PositionRow } from "@/components/lean/app/shared";
import { livePxText, tokenLimitText, tokenPxText, unitUsdText } from "@/lib/engine/per-token";
import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import { TERMINAL } from "@/components/lean/app/trade/TradeFrame";
import { featuresets } from "@/lib/tv/widgetOptions";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const src = (f: string) => readFileSync(resolve(__dirname, "../..", f), "utf8");
const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key(), P = fixtureLimits.market.markPrice;
const item = (o: object = {}) => ({ address: key(), label: "PENGU", asset: "PENGU", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, usersLong: 5n * U, usersShort: 0n, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: key(), position: null, status: 0,
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (o: { side?: "long" | "short"; size?: bigint; capital?: bigint } = {}) => ({ address: key(), seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: key(), seq: 3n },
  account: { equity: o.capital ?? 500n * U, capital: o.capital ?? 500n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side!, size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, ...o }) as unknown as SeatDesk;

afterEach(() => { cleanup(); __forgetTypedForTest(); window.localStorage.clear(); m.wallet = null; m.items = []; m.history = false; });

describe("eyes2", () => {
  it("M3: a request that got no answer is said in words, never as the browser's error", () => {
    const said = friendlyRpcError(new Error("failed to get info about account BWDr: TypeError: Failed to fetch"));
    expect(said).toContain("Check your internet connection"); expect(said).not.toContain("BWDr");
    expect(friendlyRpcError(new Error("may still land: TypeError: Failed to fetch"))).toContain("may still land");
  });

  it("M4: on a phone the card says 'Close to liquidation' once", () => {
    const health = { status: "near", side: "long", liqPrice: 60_000n, liquidatable: false, equity: 3n, maintenance: 2n };
    const r = { key: "k", name: "RAY", side: "long", item: null, notional: 1n, size: 1n, entry: null, pnl: null, health, live: null } as unknown as PositionRow;
    render(<>{positionCols({ rows: [r], closeOf: () => null, perOf: () => 1n }).map((c) => <div key={c.id}>{c.cell(r)}</div>)}</>);
    expect(screen.getAllByText(/close to liquidation/i)).toHaveLength(1); expect(positionCols({ rows: [], closeOf: () => null }).some((c) => c.id === "health")).toBe(false); // no second place that says it
  });

  it("M5: from a tablet up what the keyboard focuses stays clear of the status line", () => {
    expect(src("app/globals.css")).toMatch(/@media \(min-width: 768px\) \{\s*html \{\s*scroll-padding-bottom: 30px;/);
  });

  it("M6: a closed position is said on the portfolio and among the things that need you, in the order box's words, from one look", async () => {
    m.wallet = me; const it_ = item({ bySeat: true, seat: seat() }); m.items = [it_];
    const p = { positions: { rows: [], markets: { items: m.items, status: null, actionError: null, refresh: async () => {} }, account: { wallet: me } }, left: { data: { left: [], unread: 0 } }, leftKnown: true, unread: false, app } as never;
    render(<><Positions p={p} named={() => ({ name: "PENGU", per: 1n, mint: null }) as never} /><OwnerNotices /></>);
    const words = "Your margin fell below 10%, so your position was closed at $0.003303. What is left is yours.";
    expect((await screen.findByTestId("portfolio-closed-row")).textContent).toContain(`PENGU: ${words}`);
    fireEvent.click(screen.getByTestId("owner-notices-button"));
    expect(screen.getAllByTestId("owner-notice").map((x) => x.textContent)).toContain(`PENGU: ${words}`);
    expect(closed).toHaveBeenCalledTimes(1);
    // followed once it leaves the header, also after a reload (the money that lies there is a notice of its own); the portfolio keeps its line
    const calls = () => { fireEvent.click(screen.getByTestId("owner-notices-button")); return screen.getAllByTestId("owner-notice").map((x) => x.textContent!); };
    fireEvent.click(screen.getAllByTestId("owner-notice").find((x) => x.textContent!.includes(words))!);
    expect(calls().join()).not.toContain(words); expect(screen.getByTestId("portfolio-closed-row")).toBeTruthy();
    cleanup(); render(<OwnerNotices />); await new Promise((r) => setTimeout(r, 50)); expect(calls().join()).not.toContain(words);
  });

  it("L2: more than can go: the button that sends it says the most; without a position there is no box, one press sends all of it", () => {
    m.wallet = me; const button = () => screen.getByTestId("seat-withdraw") as HTMLButtonElement;
    const r = render(<SeatMoney d={desk({ view: seat({ size: U, side: "long" }) })} it={item()} />); fireEvent.click(screen.getByTestId("seat-money-open")); const most = screen.getByTestId("seat-free").textContent!; expect(most).toMatch(/^\$\d+\.\d\d$/);
    fireEvent.change(screen.getByTestId("seat-amount"), { target: { value: "600" } }); expect(button().disabled).toBe(true); expect(button().textContent).toBe(`At most ${most}`);
    r.unmount(); render(<SeatMoney d={desk({ view: seat() })} it={item()} />); expect(screen.queryByTestId("seat-amount")).toBeNull(); expect(button().textContent).toBe("Send to wallet"); expect(button().disabled).toBe(false);
  });

  it("L3: a smaller order against a short is called a close", () => {
    m.wallet = me;
    render(<SeatTicket it={item()} d={desk({ view: seat({ side: "short", size: (100n * U * U) / P }) })} buys setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "20" } });
    expect(screen.getByTestId("seat-submit").textContent).toBe("Close $20.00 of your short");
  });

  it("L4: without a history indexer the liquidations say so instead of loading for ever", () => {
    render(<Liquidations />); expect(document.body.textContent).toBe("There is no trade history on this network.");
  });

  it("L6 price: one price has the same digits moving, standing still, filled and as a limit", () => {
    // a market that counts 1,000 tokens a unit
    expect([tokenPxText(3_299_200n, 1_000n), unitUsdText(3.2992, 1_000n), tokenLimitText(3_299_200n, true, 1_000n)]).toEqual(Array(3).fill(livePxText(3_299_200n, 1_000n)));
    expect(tokenPxText(3_299_200n, 1_000n)).toBe("$0.0032992");
  });

  it("L6 funding: who pays, then how much", () => {
    const at = (rateE6: bigint) => fundingText({ funding: { kind: "relay", rateE6 } } as unknown as MarketItem);
    expect(at(800n)).toMatch(/^longs pay \d/); expect(at(-800n)).toMatch(/^shorts pay \d/);
  });

  it("L6 units: open interest and room say which token they count", () => {
    const x = item({ trading: undefined }); m.items = [x];
    render(<LeanAnalytics market={x.address.toBase58()} />);
    for (const id of ["lean-analytics-oi-long", "lean-analytics-oi-short", "lean-analytics-room"]) expect(screen.getByTestId(id).textContent).toContain("PENGU");
  });

  it("L6 words: nothing says that profit is counted at the mark", () => {
    for (const f of ["terminal/InfoSheet", "trade/MarketBar", "trade/LiveMark", "trade/chart/ChartKey"]) expect(src(`components/lean/app/${f}.tsx`), f).not.toMatch(/positions? (is|are) valued|your position is valued/i);
  });

  it("L8: a short stacked window keeps Long and Short in sight, and the wheel over the chart is the page's", () => {
    expect(TERMINAL).toContain("max-md:min-h-[min(440px,max(340px,100%))]");
    expect(featuresets("compact").disabled).toEqual(expect.arrayContaining(["mouse_wheel_scroll", "mouse_wheel_scale"]));
    expect(featuresets("terminal").disabled).not.toContain("mouse_wheel_scroll");
  });

  it("L9 cents: what waits is the sum of the amounts the rows show", () => {
    m.wallet = me; m.items = [item({ seat: seat({ capital: 51_515_000n }) }), item({ seat: seat({ capital: 51_515_000n }) })];
    expect(renderHook(() => usePortfolio()).result.current.waits).toBe(103_020_000n);
  });

  it("a position without any price is not counted as worth nothing: the sum in trades is not known (money review G12)", () => {
    m.wallet = me; m.items = [item({ seat: seat({ side: "long", size: 2n * U }), position: { side: "long" }, markPrice: 0n })]; expect(renderHook(() => usePortfolio()).result.current.inTrades).toBeNull();
    m.items = [item({ seat: seat({ side: "long", size: 2n * U }), position: { side: "long" } })]; expect(renderHook(() => usePortfolio()).result.current.inTrades).not.toBeNull();
  });

  it("L9 launch: the SOL beside 'You pay' is a ceiling, not the price", () => {
    expect(src("components/lean/addons/LaunchTokenPanel.tsx")).toContain("`+ ${terms ? `up to ${sol(needLamports)}` : \"…\"}`");
  });
});
