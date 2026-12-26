// @vitest-environment node
// The lists' 24 h change and line from our own record: they were Jupiter's and GeckoTerminal's, and a dash whenever those answered nothing.
import { describe, it, expect } from "vitest";
import { dayReader, ownDay, type Bar } from "@/lib/engine/index/day";
import { joinLines } from "@/lib/engine/index/day-line";

const H = 3_600_000, NOW = 1_000 * H + H / 2;
/** an hourly bar that began `ago` hours before the running one */
const bar = (ago: number, o: number, c = o): Bar => ({ t: 1_000 * H - ago * H, o: String(o), c: String(c) });

describe("one market's day", () => {
  it("a record older than a day: the change is against the price 24 h ago, and the line has at most 25 points ending at now", () => {
    const bars = Array.from({ length: 40 }, (_, i) => bar(39 - i, 100));
    bars[15] = bar(24, 80, 90); // the hour that covers the moment 24 h ago
    const d = ownDay(bars, 120, NOW)!;
    expect(d.change24h).toBe(50); // 120 against the 80 it opened at
    expect(d.since).toBeNull(); expect(d.hours).toBe(24);
    expect(d.line.length).toBeLessThanOrEqual(25);
    expect(d.line.at(-1)).toEqual([0, 1]);
    expect(d.line[0]![0]).toBe(86_400);
  });
  it("a market that never traded has its figures: the bars are of its mark", () => {
    expect(ownDay([bar(30, 100), bar(2, 100)], 110, NOW)!.change24h).toBe(10);
  });
  it("a record younger than a day says so and gives no 24 h change", () => {
    const d = ownDay([bar(5, 100), bar(4, 104)], 110, NOW)!;
    expect(d.change24h).toBeNull(); expect(d.since).toBe(10); expect(d.hours).toBe(6);
    expect(d.line[0]).toEqual([5.5 * 3_600, 0.9091]);
  });
  it("no mark or no bar: nothing", () => {
    expect(ownDay([], 100, NOW)).toBeNull();
    expect(ownDay([bar(1, 100)], 0, NOW)).toBeNull();
  });
});

describe("all markets in one answer", () => {
  const indexer = (health: object, asked: string[]) => (async (u: string) => {
    const path = new URL(u).pathname + new URL(u).search; asked.push(path);
    const body = path === "/health" ? health : path === "/lean/market-stats" ? { markets: { A: { markE6: "110", status: "live" }, B: { markE6: "90", status: "live" }, C: { markE6: "1", status: "ended" } } }
      : { candles: [bar(30, 100), bar(3, 100)] };
    return new Response(JSON.stringify(body));
  }) as unknown as typeof fetch;

  it("asks for each market's bars once an hour, and for the marks each time", async () => {
    const asked: string[] = []; let now = NOW;
    const read = dayReader(() => "http://ix", indexer({ status: "ok", behind: false }, asked), () => now);
    const first = await read();
    expect(Object.keys(first!)).toEqual(["A", "B"]); expect(first!.A!.change24h).toBe(10); expect(first!.B!.change24h).toBe(-10);
    expect(asked.filter((p) => p.startsWith("/lean/candles"))).toHaveLength(2);
    now += 60_000; await read();
    expect(asked.filter((p) => p.startsWith("/lean/candles"))).toHaveLength(2);
    now += H; await read();
    expect(asked.filter((p) => p.startsWith("/lean/candles"))).toHaveLength(4);
  });
  it("an indexer that is behind, or none at all, gives nothing and not an old change", async () => {
    expect(await dayReader(() => "http://ix", indexer({ status: "ok", behind: true }, []), () => NOW)()).toBeNull();
    expect(await dayReader(() => null)()).toBeNull();
  });
});

describe("the hours before our record", () => {
  it("come from outside, marked, and meet our first point", () => {
    const line = joinLines([[86_400, 0.8], [21_600, 0.9], [3_600, 1], [0, 1]], [[7_200, 0.95], [0, 1]]);
    expect(line.filter((p) => p[2] === 1).map((p) => p[0])).toEqual([86_400, 21_600]);
    expect(line.slice(-2)).toEqual([[7_200, 0.95], [0, 1]]);
    // on the outside line the price 2 h ago was 0.98; ours then was 0.95
    expect(line[1]![1]).toBeCloseTo(0.9 * (0.95 / 0.98), 6);
  });
  it("without an outside line ours stands alone", () => { expect(joinLines(null, [[7_200, 0.95], [0, 1]])).toEqual([[7_200, 0.95], [0, 1]]); });
});
