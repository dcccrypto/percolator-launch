// @vitest-environment happy-dom
/** Part 3, markets by the thousand: today's move follows the price beside it, room is in dollars and sorts by the order box's own sums, only the rows near the screen are built. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ageText, dayView, majorRef, ownRef } from "@/hooks/lean/day-view";
import { ownDay } from "@/lib/engine/index/day";
import { fakeMarkets, NOW_SLOT } from "@/lib/dev/fake-markets";
import type { MarketItem } from "@/lib/engine/addons/views/read";

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, push: () => {} }), usePathname: () => "/markets" }));
const shown = vi.hoisted(() => ({ volume: null as number | null }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ pending: false, forMarket: () => null, volumeOf: () => shown.volume, sparkOf: () => null }) }));
vi.mock("@/hooks/lean/useMarketIntent", () => ({ useMarketIntent: () => () => ({}) }));
import { MarketTable } from "@/components/lean/app/markets/MarketTable";
import { roomOf, roomText } from "@/components/lean/app/markets/figures";
import { poolSide } from "@/components/lean/addons/seat-ticket/pool";
import { pageGroup } from "@/components/lean/app/pages/LeanMarkets";

afterEach(cleanup);
const HOUR = 3_600_000;

describe("today's move", () => {
  const ref = { then: 100, low: 90, high: 110 };
  it("is worked out at the price shown beside it, not at the price it was read at", () => {
    // the record said -2.59 % at a mark of 97, and the price beside it has fallen by a third since
    const d = dayView({ change24h: -3, ref }, 67n, true, 97n);
    expect(d.change).toBeCloseTo(-33, 6); expect(d.low).toBeCloseTo(-33, 6); expect(d.high).toBeCloseTo(10, 6);
  });
  it("is a dash without a price, and without figures", () => {
    expect(dayView({ change24h: 4, ref }, 104n, false, 104n)).toEqual({ change: null, low: null, high: null });
    expect(dayView(null, 104n, true, 104n).change).toBeNull();
    expect(dayView({ change24h: 4, ref }, 0n, true, 104n).change).toBeNull();
  });
  it("an outside change stands as it came: a jump that the price on chain has not followed is in it already", () => {
    expect(dayView({ change24h: 20, asIs: true }, 120n, true, 100n).change).toBe(20); const d = dayView({ change24h: 20, asIs: true, ref }, 120n, true, 100n); expect(d.change).toBeCloseTo(20, 9); expect(d.high).toBeCloseTo(20, 9);
  });
  it("an outside figure without a price to count from stands alone, with no range", () => expect(dayView({ change24h: 4, note: "n" }, 104n, true, 104n)).toEqual({ change: 4, low: null, high: null, note: "n" }));
  it("comes with the lowest and highest of our own hourly bars, the mark of now among them", () => {
    const now = 100 * HOUR, bars = Array.from({ length: 30 }, (_, i) => ({ t: (70 + i) * HOUR, o: "100", c: "100", l: i === 20 ? "80" : "99", h: i === 25 ? "130" : "101" }));
    const d = ownDay(bars, 135, now)!;
    expect([d.open, d.low, d.high]).toEqual([100, 80, 135]);
    expect(ownRef(d)).toEqual({ then: 100, low: 80, high: 135 });
    // bars with no low and high of their own say only where they began and ended
    const plain = ownDay(bars.map(({ t, o, c }) => ({ t, o, c })), 135, now)!; expect([plain.low, plain.high]).toEqual([100, 135]);
  });
  it("of a major, from outside: counted from the price its change says", () => {
    const r = majorRef({ last: 110, change24h: 10, high24h: 120, low24h: 95 })!; expect(r.then).toBeCloseTo(100e6, 0); expect([r.low, r.high]).toEqual([95e6, 120e6]);
    expect(majorRef({ last: 110, change24h: null, high24h: 1, low24h: 1 })).toBeUndefined();
  });
  it("says how long a market has been open", () => {
    const at = (secs: number) => ageText(1_000n, 1_000n + BigInt(Math.round(secs / 0.4)), 0.4);
    expect([at(30), at(53 * 60), at(5 * 3600), at(8 * 86_400), at(125 * 86_400)]).toEqual(["1 min", "53 min", "5 h", "8 d", "4 mo"]);
    expect(ageText(null, 5n, 0.4)).toBeNull(); expect(ageText(9n, 5n, 0.4)).toBeNull();
  });
});

describe("room in a list", () => {
  const { items } = fakeMarkets(60);
  const lines = (list: readonly MarketItem[]) => list.map((it) => ({ it, name: it.label }));
  it("is the order box's own sum, both sides (pool.ts); nothing opens in a paused market; without a price it is not known", () => {
    let full = 0;
    for (const it of items) {
      for (const buys of [true, false]) {
        const want = it.priceCheck ? null : poolSide(it, { prices: [], capUsd: null }, buys).room;
        expect(roomOf(it, buys)).toBe(want);
        if (want !== null && want < 5_000_000n) { full++; expect(roomText(it, buys)).toBe("full"); }
      }
    }
    expect(full).toBeGreaterThan(0);
    const it = items[0]!; expect([roomOf({ ...it, halted: true }, true), roomText({ ...it, halted: true }, true)]).toEqual([0n, "none"]);
    expect(roomText({ ...it, priceCheck: "old" } as MarketItem, true)).toBe("–");
  });
  it("sorts by it, high first then low first, what is not known last", () => {
    for (const [id, buys] of [["room-long", true], ["room-short", false]] as const) {
      for (const down of [true, false]) {
        render(<MarketTable label="Markets" lines={lines(items.slice(0, 12))} sort={{ id, down }} />);
        const got = screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market")!);
        const room = got.map((k) => roomOf(items.find((x) => x.address.toBase58() === k)!, buys));
        const known = room.filter((x): x is bigint => x !== null);
        expect(known).toEqual([...known].sort((a, b) => (a === b ? 0 : (a > b) === down ? -1 : 1)));
        expect(room.slice(known.length).every((x) => x === null)).toBe(true);
        cleanup();
      }
    }
  });
  it("is one line on a phone, with the vault", () => {
    render(<MarketTable label="Markets" lines={lines(items.slice(0, 1))} />);
    expect(screen.getByTestId("lean-row-room").textContent).toMatch(/^(Room (\$[\d.,KM]+|full) long, (\$[\d.,KM]+|full) short|Full both ways) · Vault \$[\d.,KM]+$/);
  });
});

describe("thousands of rows", () => {
  it("builds only those near the screen, and keeps the height of all of them", () => {
    const { items, names } = fakeMarkets(2_400);
    const { container } = render(<MarketTable label="Markets" lines={items.map((it) => ({ it, name: names.get(it.address.toBase58())! }))} />);
    const rows = screen.getAllByTestId("lean-market-row");
    expect(rows.length).toBeLessThan(100); expect(rows.length).toBeGreaterThan(20);
    expect(parseFloat((container.firstElementChild as HTMLElement).style.paddingBottom)).toBeGreaterThan(2_000 * 40);
    // sorted as a whole, not the part that happens to be drawn
    fireEvent.click(screen.getByTestId("lean-sort-price"));
    const most = items.reduce((a, b) => (b.markPrice > a.markPrice ? b : a));
    expect(screen.getAllByTestId("lean-market-row")[0]!.getAttribute("data-market")).toBe(most.address.toBase58());
  });
  it("made-up markets are the same every time", () => {
    const a = fakeMarkets(20), b = fakeMarkets(20);
    expect(a.items.map((x) => `${x.address}${x.markPrice}`)).toEqual(b.items.map((x) => `${x.address}${x.markPrice}`)); expect(a.items[0]!.nowSlot).toBe(NOW_SLOT);
  });
});

describe("one state, one tab", () => {
  it("a market without a price is not under Trading, also one I hold a position in", () => {
    const it0 = fakeMarkets(1).items[0]!, held = { ...it0, position: { side: "long" as const, notional: 1n } };
    expect(pageGroup(held)).toBe("live");
    expect(pageGroup({ ...held, priceCheck: "old" } as MarketItem)).toBe("paused");
    expect(pageGroup({ ...held, halted: true })).toBe("paused");
  });
});

describe("the columns", () => {
  it("are those of the list: star, market, price, today, volume, vault, room on each side, leverage, funding, open since", () => {
    // with a volume to show: a column with nothing but dashes is not drawn
    shown.volume = 1_234;
    render(<MarketTable label="Markets" lines={fakeMarkets(3).items.map((it) => ({ it, name: it.label }))} />);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent!.replace(/[↓↑]/g, ""))).toEqual(["Starred", "Market", "Price", "Today: low to high, and now", "Volume 24h", "Vault", "Room long", "Room short", "Leverage", "Funding 1h", "Open since"]);
    expect(within(screen.getAllByTestId("lean-market-row")[0]!).getByTestId("lean-row-day").textContent).toBe("–");
    shown.volume = null;
  });
});

describe("the list under the hand", () => {
  const lines = (n: number) => { const { items, names } = fakeMarkets(n); return items.map((it) => ({ it, name: names.get(it.address.toBase58())! })); };
  const keys = () => screen.getAllByTestId("lean-market-row").map((r) => r.getAttribute("data-market")!);
  it("Tab goes on from the last drawn row of 2,000: focus there has the next ones drawn", () => {
    const all = lines(2_000);
    render(<MarketTable label="Markets" lines={all} />);
    for (let step = 0; step < 4; step++) {
      const rows = screen.getAllByTestId("lean-market-row"), last = rows.at(-1)!, at = all.findIndex((l) => l.it.address.toBase58() === last.getAttribute("data-market"));
      act(() => (last.querySelector("a") as HTMLElement).focus());
      expect(keys()).toContain(all[at + 1]!.it.address.toBase58());
    }
    // and a screen reader is told where in how many it is
    expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("2001");
    const top = screen.getAllByTestId("lean-market-row")[0]!;
    expect(Number(top.getAttribute("aria-rowindex"))).toBe(all.findIndex((l) => l.it.address.toBase58() === top.getAttribute("data-market")) + 2);
  });
  it("keeps every row where it is while the pointer is over them, until the person chooses something else", () => {
    const all = lines(12), r = render(<MarketTable label="Markets" lines={all} chosen="a" />), before = keys();
    fireEvent.pointerOver(screen.getAllByTestId("lean-market-row")[3]!, { pointerType: "mouse" });
    // a market leaves the chosen part and two change places
    const moved = [all[2]!, all[1]!, ...all.slice(4), all[0]!];
    r.rerender(<MarketTable label="Markets" lines={moved} chosen="a" />);
    expect(keys()).toEqual(before);
    r.rerender(<MarketTable label="Markets" lines={moved} chosen="b" />);
    expect(keys()).toEqual(moved.map((l) => l.it.address.toBase58()));
  });
  it("says why there is no room", () => {
    const it0 = { ...fakeMarkets(1).items[0]!, halted: true };
    render(<MarketTable label="Markets" lines={[{ it: it0, name: "X" }]} />);
    const cell = screen.getByTestId("lean-row-room-long"); expect(cell.textContent).toBe("none"); expect(cell.getAttribute("title")).toBeTruthy();
  });
});
