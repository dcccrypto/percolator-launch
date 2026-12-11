import { describe, it, expect, beforeEach } from "vitest";
import { tlBegin, tlMark, tlHas, tlEnd, tradeTimelines, __resetTradeTimelines } from "@/lib/perf/trade-timeline";

describe("J9 trade timeline", () => {
  beforeEach(() => __resetTradeTimelines());

  it("a mark with no order in flight records nothing (closes, deposits and other sendTx callers)", () => {
    tlMark("wallet-open");
    tlMark("confirmed");
    expect(tradeTimelines()).toHaveLength(0);
    expect(tlHas("wallet-open")).toBe(false);
  });

  it("records the first time of each stage and every mark in order", () => {
    tlBegin();
    tlMark("modal");
    tlMark("confirm");
    tlMark("sim");
    tlMark("sim"); // a retry
    tlMark("wallet-open");
    const [tl] = tradeTimelines();
    expect(tl.stages.click).toBe(0);
    expect(Object.keys(tl.stages)).toEqual(["click", "modal", "confirm", "sim", "wallet-open"]);
    expect(tl.marks.map((m) => m[0])).toEqual(["click", "modal", "confirm", "sim", "sim", "wallet-open"]);
    for (let i = 1; i < tl.marks.length; i++) expect(tl.marks[i][1]).toBeGreaterThanOrEqual(tl.marks[i - 1][1]);
    expect(tlHas("sim")).toBe(true);
  });

  it("tlEnd closes the order; later marks do nothing", () => {
    tlBegin();
    tlMark("confirm");
    tlEnd();
    tlMark("confirmed");
    const [tl] = tradeTimelines();
    expect(tl.closed).toBe(true);
    expect(tl.stages.confirmed).toBeUndefined();
    expect(tlHas("confirm")).toBe(false);
  });

  it("a new click closes an unfinished earlier order", () => {
    tlBegin();
    tlMark("confirm");
    tlBegin();
    tlMark("wallet-open");
    const [a, b] = tradeTimelines();
    expect(a.closed).toBe(true);
    expect(a.stages["wallet-open"]).toBeUndefined();
    expect(b.stages["wallet-open"]).toBeDefined();
  });

  it("holds only stage names and times: no addresses, keys or signatures", () => {
    tlBegin();
    tlMark("sent");
    const json = JSON.stringify(tradeTimelines());
    expect(json).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/); // no base58 key or signature
    expect(Object.keys(tradeTimelines()[0]).sort()).toEqual(["closed", "id", "marks", "stages", "startEpochMs"]);
  });

  it("keeps at most 300 orders", () => {
    for (let i = 0; i < 320; i++) tlBegin();
    expect(tradeTimelines()).toHaveLength(300);
  });
});
