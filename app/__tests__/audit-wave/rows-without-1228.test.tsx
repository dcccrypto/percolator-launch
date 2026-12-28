// @vitest-environment happy-dom
/**
 * Trade rows of the indexer without side, size or price, in every place that reads them. A position of an account that owed more than it had is closed by the program: its row says only that it was
 * closed. And a liquidation with a price names the side of the POSITION, not of the trade (live-test-1225: long 10 at 100, liquidated at 80, price back at 120 showed the vault -600, right is +200).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";

const ME = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", M = "Hhc999RxsLKQnbraeUvtjKsDwgy8TPQ7jyXKU4Q8qPK3", OTHER = "HKCh9QbXQ1c4b8m7cQyL6m5m7f4kZy2n9o3wXJ4N5sVt";
const h = vi.hoisted(() => ({ raw: [] as unknown[], events: [] as unknown[], volume: undefined as unknown }));
vi.mock("next/navigation", () => ({ useParams: () => ({ wallet: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }) }));
vi.mock("swr", async (o) => { const real = await o<typeof import("swr")>(); return { ...real, default: ((k: unknown, ...a: unknown[]) => (k === "/api/lean/index-stats" && h.volume !== undefined ? { data: { volume: h.volume } } : (real.default as (...x: unknown[]) => unknown)(k, ...a))) as typeof real.default }; });
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>();
  return { ...real, useIndexerTrades: () => ({ rows: real.tradeRowsOf({ trades: h.raw }), error: null, enabled: true }), useIndexerEvents: (f: { kind?: string }) => ({ rows: h.events.filter((e) => (e as { kind: string }).kind === f.kind), error: null, enabled: true }) };
});
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true } }),
  useLeanMarkets: () => ({ items: [], busy: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6 }), useLeanAppFaucet: () => ({}),
}));

import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import LeanLeaderboard from "@/components/lean/app/pages/LeanLeaderboard";
import LeanTrader from "@/components/lean/app/pages/LeanTrader";
import { History } from "@/components/lean/app/pages/portfolio/History";
import { AgainstLine } from "@/components/lean/app/pages/creator/PoolResult";
import { Trades } from "@/components/lean/app/terminal/Trades";
import { useLiquidations } from "@/components/lean/app/shared";
import { tradeRowsOf } from "@/hooks/lean/useLeanIndexer";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import type { ChartTheme } from "@/hooks/useChartTheme";
import { againstTraders, holdersOf } from "@/lib/engine/addons/views/pool-book";
import { tradesCsv } from "@/lib/engine/addons/views/history-export";
import { dayVolume } from "@/lib/engine/index/volume";
import { fillMarks } from "@/lib/tv/lean/marks";

const HOUR = 3_600_000, ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
let n = 0;
const row = (o: object = {}) => ({ slab_address: M, trader: ME, side: "long", size: "10000000", price: 100, fee: 0, tx_signature: `s${++n}`, asset_index: 0, leg_index: 0, is_liquidation: false, created_at: ago(5), kind: "trade", ...o });
/** as the program closes an account that owed more than it had */
const broke = (o: object = {}) => row({ side: null, price: null, is_liquidation: true, created_at: ago(3), ...o });
const text = (id: string) => screen.getByTestId(id).textContent;
beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test"); Object.assign(h, { raw: [], events: [], volume: undefined }); n = 0; });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("24 h volume", () => {
  it("a position closed by the program is no trade: every market keeps its figure", () => expect(dayVolume([broke(), row(), row({ slab_address: OTHER, price: 50 })])).toEqual({ [M]: 1000, [OTHER]: 500 }));
  it("so is a position cleared in an ended market", () => expect(dayVolume([row({ kind: "wind_down_close", price: null, side: "short" }), row()])).toEqual({ [M]: 1000 }));
  it("a liquidation that was a trade, with a price, counts", () => expect(dayVolume([row({ is_liquidation: true, price: 80, created_at: ago(3) }), row()])).toEqual({ [M]: 1800 }));
  it("a position closed by the program whose time is missing too blanks nothing; a trade without a time could be of any day", () => {
    expect(dayVolume([broke({ created_at: undefined }), broke({ created_at: null, size: null }), row()])).toEqual({ [M]: 1000 }); expect(dayVolume([row({ created_at: null }), row()])).toBeNull();
  });
  it("on a full page a close by the program still says how far back the page reaches", () => {
    expect(dayVolume([row(), broke({ created_at: ago(30) })], Date.now(), 2)).toEqual({ [M]: 1000 }); expect(dayVolume([row(), broke()], Date.now(), 2)).toBeNull();
  });
  it("an old row blanks nothing, whatever it lacks", () => expect(dayVolume([row(), row({ price: null, size: null, created_at: ago(48) })])).toEqual({ [M]: 1000 }));
  it.each([["size", { size: null }], ["price", { price: null }], ["empty size", { size: "" }]])("a trade of the day without %s: its market is not known, never a smaller sum, and the others stay", (_n, o) =>
    expect(dayVolume([row(o), row(), row({ slab_address: OTHER })])).toEqual({ [M]: null, [OTHER]: 1000 }));
  it("a market that is not known is not shown as $0; one without trades is", () => {
    h.volume = { [M]: null, [OTHER]: 5 }; const of = renderHook(() => useIndexStats()).result.current.volumeOf, at = (a: string) => of({ address: { toBase58: () => a } } as never);
    expect([at(M), at(OTHER), at("no trades")]).toEqual([null, 5, 0]);
  });
});

describe("Against traders", () => {
  const u = 1_000_000n, NONE = { long: 0n, short: 0n }, mark = (hours: number, px: number) => ({ at: Date.now() - hours * HOUR, px: BigInt(px) * u }), marks = [mark(4, 90), mark(2, 80), mark(1, 120)];
  type R = ReturnType<typeof againstTraders>;
  const line = (raw: object[], sides: { long: bigint; short: bigint }) => { const r = againstTraders(tradeRowsOf({ trades: raw }), M, marks, sides) as R | { at: number; v: bigint }[]; return r && (Array.isArray(r) ? r : r.points).map((p) => Number(p.v) / 1e6); };
  it("a liquidation closes the position: long 10 at 100, liquidated at 80, price at 120: +200", () => {
    expect(line([row({ is_liquidation: true, price: 80, created_at: ago(3) }), row()], NONE)).toEqual([100, 200, 200]);
    expect(line([row({ is_liquidation: true, side: "short", price: 120, created_at: ago(3) }), row({ side: "short" })], NONE)).toEqual([-100, 200, 200]);
  });
  it("half of it liquidated: the other half goes on", () => expect(line([row({ is_liquidation: true, price: 80, size: "5000000", created_at: ago(3) }), row()], { long: 5n * u, short: 0n })).toEqual([100, 200, 0]));
  it.each([["with its size", {}], ["without", { size: null }]])("closed by the program, %s: the line ends there, and says since when", (_n, o) => {
    const raw = [broke(o), row()], r = againstTraders(tradeRowsOf({ trades: raw }), M, marks, NONE);
    expect(line(raw, NONE)).toEqual([100]); expect(r!.until).toBe(Date.parse(raw[0]!.created_at));
  });
  it("a close that is missing, or a row that does not fit what the trader held: no line", () => {
    expect(line([row()], NONE)).toBeNull(); // the record has it open, the chain does not
    expect(line([broke()], NONE)).toBeNull(); expect(line([broke({ size: "20000000" }), row()], NONE)).toBeNull(); expect(line([broke({ side: "short" }), row()], NONE)).toBeNull();
    expect(line([broke({ trader: undefined }), row()], NONE)).toBeNull(); expect(line([row({ side: null })], { long: 10n * u, short: 0n })).toBeNull();
  });
  it("a liquidation that is a few units larger than the position closes it and opens nothing on the other side", () => {
    const raw = [row({ is_liquidation: true, price: 80, size: "10000050", created_at: ago(3) }), row()];
    expect(holdersOf(tradeRowsOf({ trades: raw }), M, 120n * u, NONE)).toEqual([]); expect(line(raw, NONE)).toEqual([100, 200, 200]);
  });
  it("an ordinary trade without a price is no close: no line and no list, not a line that ends 'because a position was closed'", () => {
    for (const price of [null, 0]) { const raw = tradeRowsOf({ trades: [row({ trader: "B", size: "5000000", price, created_at: ago(3) }), row()] }), all = { long: 15n * u, short: 0n }; expect(againstTraders(raw, M, marks, all)).toBeNull(); expect(holdersOf(raw, M, 120n * u, all)).toBeNull(); }
  });
  it("a position cleared in an ended market has no price: the line ends there", () => {
    const raw = [row({ kind: "wind_down_close", side: "short", price: null, created_at: ago(3) }), row()]; expect(line(raw, NONE)).toEqual([100]); expect(againstTraders(tradeRowsOf({ trades: raw }), M, marks, NONE)!.until).toBe(Date.parse(raw[0]!.created_at));
  });
  it("a liquidation with a price but without a size may have closed a part only: the line ends there", () => {
    expect(line([broke({ size: null, created_at: ago(0.5) }), row({ size: "5000000", price: 90, created_at: ago(1.5) }), row({ is_liquidation: true, price: 80, size: null, created_at: ago(3) }), row()], NONE)).toEqual([100]);
  });
  it("the others who hold a position are still named, with their entry", () => {
    const list = holdersOf(tradeRowsOf({ trades: [broke(), row({ trader: "B", price: 110, size: "3000000", created_at: ago(4) }), row()] }), M, 120n * u, { long: 3n * u, short: 0n });
    expect(list?.map((x) => [x.trader, x.held, x.entry])).toEqual([["B", 3n * u, 110n * u]]);
    expect(holdersOf(tradeRowsOf({ trades: [row({ is_liquidation: true, price: 80, created_at: ago(3) }), row()] }), M, 120n * u, NONE)).toEqual([]);
  });
  it("the page says that the line ends and why; a whole one says nothing", () => {
    const points = [{ at: 1, v: 0n }, { at: 2, v: 5n * u }], one = render(<AgainstLine line={{ points, until: Date.parse("2026-12-28T10:32:00") }} />);
    expect(one.container.textContent).toMatch(/^Against traders, until Dec 28, 10:32.AM/); expect(text("pool-chart-until")).toMatch(/no price for it, so this line ends there/); expect(screen.getByTestId("pool-chart").getAttribute("aria-label")).toMatch(/at its end/); one.unmount();
    const two = render(<AgainstLine line={{ points, until: null }} />); expect(screen.queryByTestId("pool-chart-until")).toBeNull(); expect(two.container.textContent).not.toMatch(/until/); two.unmount();
    expect(render(<AgainstLine line={null} />).container.textContent).toBe("");
  });
});

describe("the wallet's history", () => {
  const named = () => ({ name: "WIF", per: 1n, mint: null, official: false, listed: false });
  it("a closed position without side and price: liquidated, with its size, and a dash for what is not known", () => {
    h.raw = [broke(), broke({ size: null })]; render(<History trader={ME} named={named as never} />);
    const [a, b] = screen.getAllByTestId("lean-portfolio-history-row").map((r) => r.textContent!);
    expect(a).toMatch(/liquidated/); expect(a).toMatch(/–10$/); expect(b).toMatch(/––$/); expect(a + b).not.toMatch(/\$|NaN|null|long|short/i);
  });
  it("the file leaves empty what is not known", () => {
    const lines = tradesCsv(tradeRowsOf({ trades: [broke(), broke({ size: null })] }), () => ({ name: "WIF", per: 1n })).split("\r\n").slice(1).map((l) => l.split(",").slice(1, 7).join(","));
    expect(lines).toEqual(["WIF,,liquidated,10,,", "WIF,,liquidated,,,"]);
  });
  it("the table of trades", () => {
    h.raw = [broke({ size: null })]; render(<Trades market={M} limit={5} testid="t" />); expect(screen.getByTestId("t-row").textContent).toMatch(/Liquidated––/); expect(text("t-row")).not.toMatch(/NaN|null|\(/);
  });
});

describe("sums over trades", () => {
  it("leaderboard: a liquidation is no trade of the person, and a trade without a size makes the volume unknown, not smaller", () => {
    h.raw = [broke(), row(), row({ trader: "B" }), row({ trader: "B", size: null }), broke({ trader: "C" })]; render(<LeanLeaderboard />);
    const of = (t: string) => screen.getAllByTestId("lean-leaderboard-row").find((r) => r.getAttribute("data-trader") === t)?.textContent;
    expect(of(ME)).toMatch(/\$1,0001/); expect(of("B")).toMatch(/–2/); expect(of("B")).not.toMatch(/\$/); expect(of("C")).toBeUndefined();
  });
  it("a trader's page", () => {
    h.raw = [broke(), row()]; const one = render(<LeanTrader />); expect([text("lean-trader-trades"), text("lean-trader-volume")].join()).toMatch(/1,.*\$1,000$/); expect(text("lean-trader-trades")).not.toMatch(/2/); one.unmount();
    h.raw = [row({ size: null }), row()]; render(<LeanTrader />); expect(text("lean-trader-volume")).toMatch(/–$/);
  });
  it("analytics", () => {
    h.raw = [broke(), row()]; const one = render(<LeanAnalytics />); expect(text("lean-analytics-total-volume")).toMatch(/\$1,000$/); expect(text("lean-analytics-total-trades")).toMatch(/1$/); one.unmount();
    h.raw = [row({ size: null }), row({ slab_address: OTHER })]; render(<LeanAnalytics />); expect(text("lean-analytics-total-volume")).toMatch(/–$/);
  });
});

describe("signs on the chart", () => {
  const theme = { upColor: "up", downColor: "down", bg: "#000000" } as ChartTheme, marks = (...raw: object[]) => fillMarks(tradeRowsOf({ trades: raw }), 1n, theme).map((m) => [m.label, m.text, m.color.border]);
  it("a liquidation is on the chart also without side, size and price", () => {
    expect(marks(broke())).toEqual([["L", "Liquidated 10", "down"]]); expect(marks(broke({ size: null }))).toEqual([["L", "Liquidated", "down"]]);
  });
  it("a long that is liquidated is sold, a short is bought back", () => expect([marks(row({ is_liquidation: true })), marks(row({ is_liquidation: true, side: "short" }))].flat().map((x) => x[2])).toEqual(["down", "up"]));
});

describe("the list of liquidations", () => {
  it("bears an event without details, and names the account", () => {
    h.events = [{ signature: "e1", kind: "liquidation", slab_address: M, actor: null, subject: "SEAT", amount: null }]; h.raw = [broke({ tx_signature: "e2" })];
    expect(renderHook(() => useLiquidations({})).result.current.rows?.map((r) => [r.signature, r.portfolios])).toEqual([["e1", ["SEAT"]], ["e2", []]]);
  });
});
