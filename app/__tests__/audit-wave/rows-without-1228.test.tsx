// @vitest-environment happy-dom
/**
 * Trade rows of the indexer without side, size or price, in every place that reads them. A position of an account that owed more than it had is closed by the program: its row says only that it was
 * closed. And a liquidation with a price names the side of the POSITION, not of the trade (live-test-1225: long 10 at 100, liquidated at 80, price back at 120 showed the vault -600, right is +200).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";

const ME = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", M = "Hhc999RxsLKQnbraeUvtjKsDwgy8TPQ7jyXKU4Q8qPK3", OTHER = "HKCh9QbXQ1c4b8m7cQyL6m5m7f4kZy2n9o3wXJ4N5sVt";
const h = vi.hoisted(() => ({ raw: [] as unknown[] | undefined, events: [] as unknown[] | undefined, down: "", volume: undefined as unknown }));
vi.mock("next/navigation", () => ({ useParams: () => ({ wallet: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }) }));
vi.mock("swr", async (o) => { const real = await o<typeof import("swr")>(); return { ...real, default: ((k: unknown, ...a: unknown[]) => (k === "/api/lean/index-stats" && h.volume !== undefined ? { data: { volume: h.volume } } : (real.default as (...x: unknown[]) => unknown)(k, ...a))) as typeof real.default }; });
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>();
  return { ...real, useIndexerTrades: () => ({ rows: h.raw && real.tradeRowsOf({ trades: h.raw }), error: h.down === "trades" ? "down" : null, enabled: true }), useIndexerEvents: (f: { kind?: string }) => ({ rows: h.events?.filter((e) => (e as { kind: string }).kind === f.kind), error: h.down === "events" ? "down" : null, enabled: true }) };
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
import { useRecord } from "@/components/lean/app/pages/LeanCreatorMarket";
import { NotKnown } from "@/components/lean/app/pages/creator/PoolResult";
import { Liquidations, Trades } from "@/components/lean/app/terminal/Trades";
import { useLiquidations } from "@/components/lean/app/shared";
import { tradeRowsOf } from "@/hooks/lean/useLeanIndexer";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import type { ChartTheme } from "@/hooks/useChartTheme";
import { againstTraders, EVENTS_ASKED, holdersOf, rowsIfWhole } from "@/lib/engine/addons/views/pool-book";
import { tradesCsv } from "@/lib/engine/addons/views/history-export";
import { dayVolume } from "@/lib/engine/index/volume";
import { fillMarks } from "@/lib/tv/lean/marks";

const HOUR = 3_600_000, ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
let n = 0;
const row = (o: object = {}) => ({ slab_address: M, trader: ME, side: "long", size: "10000000", price: 100, fee: 0, tx_signature: `s${++n}`, asset_index: 0, leg_index: 0, is_liquidation: false, created_at: ago(5), kind: "trade", ...o });
/** as the program closes an account that owed more than it had */
const broke = (o: object = {}) => row({ side: null, price: null, is_liquidation: true, created_at: ago(3), ...o });
const text = (id: string) => screen.getByTestId(id).textContent;
beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test"); Object.assign(h, { raw: [], events: [], down: "", volume: undefined }); n = 0; });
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
  const line = (raw: object[], sides: { long: bigint; short: bigint }) => againstTraders(tradeRowsOf({ trades: raw }), M, marks, sides)?.map((p) => Number(p.v) / 1e6) ?? null;
  const list = (raw: object[], sides: { long: bigint; short: bigint }) => holdersOf(tradeRowsOf({ trades: raw }), M, 120n * u, sides)?.map((x) => [x.trader, x.held / u, x.entry && x.entry / u]) ?? null;
  it("a liquidation closes the position: long 10 at 100, liquidated at 80, price at 120: +200", () => {
    expect(line([row({ is_liquidation: true, price: 80, created_at: ago(3) }), row()], NONE)).toEqual([100, 200, 200]);
    expect(line([row({ is_liquidation: true, side: "short", price: 120, created_at: ago(3) }), row({ side: "short" })], NONE)).toEqual([-100, 200, 200]);
    expect(list([row({ is_liquidation: true, price: 80, created_at: ago(3) }), row()], NONE)).toEqual([]);
  });
  it("half of it liquidated: the other half goes on", () => expect(line([row({ is_liquidation: true, price: 80, size: "5000000", created_at: ago(3) }), row()], { long: 5n * u, short: 0n })).toEqual([100, 200, 0]));
  it.each([["side and price", {}], ["side, price and size", { size: null }], ["price", { side: "long" }], ["size", { side: "long", price: 80, size: null }], ["side", { price: 80 }]])("a close without %s: no line and no list, nothing is worked out for it", (_n, o) => {
    const short = "side" in o ? { side: "short" } : {}, tiny = { trader: "B", size: "50" }; // of a short, and of one so small that the sums agree without it
    for (const raw of [[broke(o), row()], [broke({ ...o, ...short }), row({ side: "short" })], [broke({ ...tiny, ...o }), row(tiny)]]) { expect(line(raw, NONE)).toBeNull(); expect(list(raw, NONE)).toBeNull(); }
  });
  it("two seats closed against each other have one row, the buyer's: a later close without size or side does not hide the other one (council app10, F1: -400 for 0)", () => {
    const [A, B] = [{ trader: "A" }, { trader: "B" }], before = [row({ ...B, price: 90, created_at: ago(3) }), row({ ...B, side: "short" }), row({ ...A })];
    expect(line(before, NONE)).toBeNull();
    expect(line([broke({ ...A, size: null, created_at: ago(0.5) }), row({ ...A, size: "1000000", price: 130, created_at: ago(2.5) }), ...before], NONE)).toBeNull();
    expect(line([broke({ ...A, size: "5000000", created_at: ago(0.5) }), row({ ...A, side: "short", size: "5000000", created_at: ago(2.5) }), ...before], NONE)).toBeNull();
  });
  it("a close that is missing, or a row that does not fit what the trader held: no line", () => {
    expect(line([row()], NONE)).toBeNull(); // the record has it open, the chain does not
    const liq = (o: object) => row({ is_liquidation: true, price: 80, created_at: ago(3), ...o });
    expect(line([liq({})], NONE)).toBeNull(); expect(line([liq({ size: "20000000" }), row()], NONE)).toBeNull(); expect(line([liq({ side: "short" }), row()], NONE)).toBeNull();
    expect(line([liq({ trader: undefined }), row()], NONE)).toBeNull(); expect(line([row({ side: null })], { long: 10n * u, short: 0n })).toBeNull();
  });
  it("a liquidation that is a few units larger than the position closes it and opens nothing on the other side", () => {
    const raw = [row({ is_liquidation: true, price: 80, size: "10000050", created_at: ago(3) }), row()]; expect(list(raw, NONE)).toEqual([]); expect(line(raw, NONE)).toEqual([100, 200, 200]);
  });
  it("two rows of one second: the indexer has them by signature, so their order decides nothing, and no entry price is claimed for them", () => {
    const at = { created_at: ago(5) }, liq = row({ is_liquidation: true, price: 80, ...at }), more = row({ ...at, trader: "B", side: "short" });
    for (const raw of [[liq, row(at)], [row(at), liq]]) { expect(line(raw, NONE)).toEqual([200, 200, 200]); expect(list(raw, NONE)).toEqual([]); }
    const three = [row({ ...at, size: "5000000", price: 120 }), row({ ...at, side: "short" }), row(at)], sides = { long: 5n * u, short: 10n * u };
    for (const raw of [[...three, more], [more, ...three].reverse(), [three[1]!, more, three[0]!, three[2]!]]) { expect(list(raw, sides)?.sort()).toEqual([[ME, 5n, null], ["B", -10n, 100n]]); expect(line(raw, sides)).toEqual([50, 0, 200]); }
  });
  it("a trade without a price, or a position cleared in an ended market: no line and no list", () => {
    for (const o of [{ price: null }, { price: 0 }, { kind: "wind_down_close", side: "short", price: null, size: "10000000" }]) {
      const raw = [row({ size: "5000000", created_at: ago(3), ...o }), row()], sides = o.kind ? NONE : { long: 15n * u, short: 0n }; expect(line(raw, sides)).toBeNull(); expect(list(raw, sides)).toBeNull();
    }
  });
  it("the others who hold a position are still named after a liquidation with its price", () =>
    expect(list([row({ is_liquidation: true, price: 80, created_at: ago(3) }), row({ trader: "B", price: 110, size: "3000000", created_at: ago(4) }), row()], { long: 3n * u, short: 0n })).toEqual([["B", 3n, 110n]]));
});

/** percolator-indexer#597 since 628cdd0: a Core Op 12 that somebody sends directly, and a takeover, have no row at all, only this event */
const told = (o: object = {}, d: object = {}) => ({ signature: `t${++n}`, kind: "unresolved_fill", slab_address: M, actor: null, subject: null, amount: null, created_at: ago(3), detail: { op: "Liquidate", reason: "a Core Op 12 outside the RiskController", portfolios: ["LOSER"], unknown: ["row"], ...d }, ...o });
describe("a close that has no row, only an event that tells of it", () => {
  it("the vault owner's line and list are gone for that market and no other one", () => {
    const rows = [1, 2];
    expect(rowsIfWhole(rows, [told()], M)).toBeUndefined(); expect(rowsIfWhole(rows, [told()], OTHER)).toBe(rows); expect(rowsIfWhole(rows, [], M)).toBe(rows);
    expect(rowsIfWhole(rows, [told({ slab_address: null })], OTHER)).toBeUndefined(); // over several markets: it could be this one
  });
  it("the events are not read yet, or the list of them is cut: nothing is claimed", () => {
    expect(rowsIfWhole([1], undefined, M)).toBeUndefined(); expect(rowsIfWhole([1], Array.from({ length: EVENTS_ASKED }, () => told({ slab_address: OTHER })), M)).toBeUndefined();
  });
  it("a takeover moves a position from one to the other and both sums stay: without the event the list would name the wrong people", () => {
    const u = 1_000_000n, raw = tradeRowsOf({ trades: [row({ trader: "TAKER", size: "5000000" }), row({ trader: "LOSER", size: "15000000" })] }), sides = { long: 20n * u, short: 0n };
    expect(holdersOf(raw, M, 100n * u, sides)).toHaveLength(2); expect(holdersOf(rowsIfWhole(raw, [told()], M), M, 100n * u, sides)).toBeNull();
  });
  it("it is in no volume and no count of trades, blanks no market, and the list of liquidations names whom it closed, not the taker", () => {
    h.raw = [row()]; h.events = [told({}, { portfolios: ["LOSER", "TAKER"] }), told({ slab_address: null })]; render(<LeanAnalytics />);
    expect([text("lean-analytics-total-volume"), text("lean-analytics-total-trades"), text("lean-analytics-total-liquidations")].join()).toMatch(/\$1,000,.*1,.*2$/); cleanup();
    render(<Liquidations market={M} />); const got = screen.getAllByTestId("lean-liquidations-row").map((r) => r.textContent!); expect(got).toHaveLength(2); expect(got[0]).toMatch(/LOSE…OSER/); expect(got.join()).not.toMatch(/TAKER|null|undefined|NaN/); cleanup();
    h.raw = [row()]; render(<LeanLeaderboard />); expect(text("lean-leaderboard-row")).toMatch(/\$1,0001/);
  });
});

describe("when the record can be whole", () => {
  const u = 1_000_000n, NONE = { long: 0n, short: 0n }, record = (ended = false) => renderHook(() => useRecord(M, ended)).result.current;
  const A = { trader: "A" }, B = { trader: "B" };
  it("in a market that has ended a position is cleared without a trade: with a sale that has no row either the sums agree, and the line would say 0 where it is -100 (council app11)", () => {
    // A buys 10 at 100, B sells 10 at 100; the two are closed against each other at 90: one row, the buyer's. A sells 10 at 90; the market ends and A's short is cleared: only an event
    h.raw = [row({ ...A, side: "short", price: 90, created_at: ago(2) }), row({ ...B, price: 90, created_at: ago(3) }), row({ ...B, side: "short" }), row(A)];
    h.events = [{ signature: "c", kind: "dead_leg_cleared", slab_address: M, actor: "A", subject: null, amount: null, detail: { wind_down: true, side: null } }];
    const marks = [{ at: Date.now(), px: 100n * u }], old = tradeRowsOf({ trades: h.raw });
    expect(againstTraders(old, M, marks, NONE)?.map((p) => p.v)).toEqual([0n]); // what the rows alone say
    const r = record(true); expect(r.fills).toBeUndefined(); expect(r.read).toBe(true); expect(againstTraders(r.fills, M, marks, NONE)).toBeNull(); expect(holdersOf(r.fills, M, 100n * u, NONE)).toBeNull();
  });
  it("control: in a market that runs, both lists read, nothing told of: the record is taken", () => { h.raw = [row()]; const r = record(); expect(r.fills).toHaveLength(1); expect(r.read).toBe(true); });
  it.each(["trades", "events"])("the list of %s was read and does not answer any more: what came since is not known, nothing is claimed", (down) => {
    h.raw = [row()]; h.down = down; const r = record(); expect(r.fills).toBeUndefined(); expect(r.read).toBe(true);
  });
  it("events that could never be read: the sentence; trades or events on their way: neither a figure nor the sentence", () => {
    h.raw = [row()]; h.events = undefined; let r = record(); expect([r.fills, r.read]).toEqual([undefined, false]);
    h.down = "events"; r = record(); expect([r.fills, r.read]).toEqual([undefined, true]);
    Object.assign(h, { raw: undefined, events: [], down: "" }); r = record(); expect([r.fills, r.read]).toEqual([undefined, false]);
  });
  it("told of a close there that has no row: not taken", () => { h.raw = [row()]; h.events = [told()]; const r = record(); expect([r.fills, r.read]).toEqual([undefined, true]); });
});

it("what is not known is said in one sentence, without a figure", () => {
  render(<NotKnown what="Who holds these is" testid="x" />); expect(text("x")).toBe("Who holds these is not known: the record of this market's trades may not be complete.");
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
