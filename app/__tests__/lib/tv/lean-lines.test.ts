/** The levels on the chart are per token and are the chain's own numbers; the mark is never taken for the candles' price. */
import { describe, expect, it } from "vitest";
import { DARK_THEME, LIGHT_THEME } from "@/hooks/useChartTheme";
import { tokensPer } from "@/lib/engine/per-token";
import { CLOSE_COLOR, MARK_TEXT, leanLines, type LeanLevels } from "@/lib/tv/lean/lines";
import { PositionLines } from "@/lib/tv/positionLines";
import { ACCENT } from "@/lib/tv/theme";

const none: LeanLevels = { mark: 34_600_000n, entry: null, liq: null, close: null };

describe("leanLines", () => {
  it("a market counting in 1,000 tokens: every level is one token's price", () => {
    const l = leanLines({ mark: 34_600_000n, entry: 35_000_000n, liq: 20_000_000n, close: 33_000_000n }, 1_000n, "dex", DARK_THEME);
    expect([l.mark!.price, l.entry!.price, l.liq!.price, l.close!.price]).toEqual([0.0346, 0.035, 0.02, 0.033]);
  });
  it("property, both ways, down to very small prices: price x tokens per unit is the signed number", () => {
    let seed = 5n;
    const rnd = (below: bigint) => (seed = (seed * 6_364_136_223_846_793_005n + 1n) % (1n << 64n)) % below;
    for (const unitExp of [-6, -9, -12]) for (let i = 0; i < 500; i++) {
      const per = tokensPer({ unitExp }), px = 1n + rnd(10n ** (1n + rnd(13n)));
      const got = leanLines({ mark: px, entry: px, liq: px, close: null }, per, "dex", DARK_THEME);
      for (const line of [got.mark!, got.entry!, got.liq!]) expect(BigInt(Math.round(line.price * Number(per) * 1e6))).toBe(px);
    }
  });
  it("no words lie on the mark: the key over the chart names it", () => {
    expect(leanLines(none, 1n, "dex", DARK_THEME).mark!.text).toBe(MARK_TEXT);
  });
  it("where the candles are the mark itself there is no second mark line", () => {
    expect(leanLines(none, 1n, "mark", DARK_THEME).mark).toBeUndefined();
  });
  it("close-now is drawn only when it is not the mark, and in a colour of its own", () => {
    expect(leanLines({ ...none, close: 34_590_000n }, 1n, "dex", DARK_THEME).close).toBeUndefined();
    expect(leanLines({ ...none, close: 34_000_000n }, 1n, "dex", DARK_THEME).close!.color).toBe(CLOSE_COLOR);
    for (const theme of [DARK_THEME, LIGHT_THEME]) for (const other of [ACCENT, theme.upColor, theme.downColor, theme.entryLine]) expect(CLOSE_COLOR).not.toBe(other);
  });
  it("no position, no lines of one", () => {
    expect(Object.keys(leanLines(none, 1n, "dex", DARK_THEME))).toEqual(["mark"]);
  });
});

describe("a level line that cannot be moved for a moment", () => {
  it("stays the only one: no second, out-of-date line next to it", async () => {
    const alive = new Map<string, number>();
    let busy = false, n = 0;
    const chart = {
      createShape: (p: { price: number }) => { const id = `l${++n}`; alive.set(id, p.price); return Promise.resolve(id); },
      // TradingView between two bar sizes: the drawing is there, moving it throws
      getShapeById: (id: string) => { if (!alive.has(id)) throw new Error("gone"); return { setPoints: (ps: { price: number }[]) => { if (busy) throw new Error("no bars"); alive.set(id, ps[0]!.price); }, setProperties: () => {} }; },
      removeEntity: (id: string) => { alive.delete(id); },
    };
    const lines = new PositionLines(() => chart as never, () => 1000);
    const liq = (price: number) => ({ liq: { price, color: "#f00", style: 0 as const, width: 2 as const, text: "Your liquidation" } });
    lines.sync(liq(0.00336));
    await Promise.resolve();
    busy = true;
    lines.sync(liq(0.00334));
    busy = false;
    lines.sync(liq(0.00334));
    await Promise.resolve();
    expect([...alive.values()]).toEqual([0.00334]);
    // one that is really gone is drawn again at once
    alive.clear();
    lines.sync(liq(0.00334));
    expect([...alive.values()]).toEqual([0.00334]);
  });
  it("while the bars are read again the library only lists it: no second one beside it", async () => {
    const alive = new Set<string>(); let reading = false, n = 0;
    const chart = {
      createShape: () => { const id = `l${++n}`; alive.add(id); return Promise.resolve(id); },
      getShapeById: (id: string) => { if (reading || !alive.has(id)) throw new Error("no such drawing"); return { setPoints: () => {}, setProperties: () => {} }; },
      getAllShapes: () => [...alive].map((id) => ({ id, name: "horizontal_line" })), removeEntity: (id: string) => { alive.delete(id); },
    };
    const lines = new PositionLines(() => chart as never, () => 1000), entry = { entry: { price: 0.07, color: "#fff", style: 2 as const, width: 1 as const, text: "Your entry" } };
    lines.sync(entry); await Promise.resolve();
    reading = true; lines.sync(entry); await Promise.resolve(); reading = false; lines.sync(entry); await Promise.resolve();
    expect([...alive]).toEqual(["l1"]);
    alive.clear(); lines.sync(entry); await Promise.resolve(); expect([...alive]).toEqual(["l2"]); // really gone: drawn again
  });
  it("right after a load it is not even listed: the one drawn instead stays, the one that comes back goes", async () => {
    const alive = new Set<string>(); let away: string[] = [], n = 0;
    const chart = {
      createShape: () => { const id = `l${++n}`; alive.add(id); return Promise.resolve(id); },
      getShapeById: (id: string) => { if (!alive.has(id)) throw new Error("no such drawing"); return { setPoints: () => {}, setProperties: () => {} }; },
      getAllShapes: () => [...alive].map((id) => ({ id, name: "horizontal_line" })), removeEntity: (id: string) => { alive.delete(id); },
    };
    const lines = new PositionLines(() => chart as never, () => 1000), entry = { entry: { price: 0.07, color: "#fff", style: 2 as const, width: 1 as const, text: "Your entry" } };
    lines.sync(entry); await Promise.resolve();
    away = [...alive]; alive.clear(); lines.sync(entry); await Promise.resolve();
    for (const id of away) alive.add(id);
    expect(alive.size).toBe(2); lines.sync(entry); await Promise.resolve(); expect([...alive]).toEqual(["l2"]);
    lines.sync({}); expect(alive.size).toBe(0);
  });
});
