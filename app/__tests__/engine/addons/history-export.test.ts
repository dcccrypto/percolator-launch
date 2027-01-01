import { describe, expect, it } from "vitest";
import { shownTrades, tradesCsv, type TradeLike } from "@/lib/engine/addons/views/history-export";

const t = (over: Partial<TradeLike>): TradeLike => ({ slab_address: "A", side: "long", size: "2000000", price: 1.5, created_at: "2026-12-26T01:00:00.000Z", tx_signature: "sig", kind: "trade", ...over });
const rows = [t({}), t({ slab_address: "B", side: "short" }), t({ is_liquidation: true }), t({ kind: "wind_down_close", side: null })];

describe("history: filter", () => {
  it("by market and by what happened", () => {
    expect(shownTrades(rows, { market: null, what: "all" })).toHaveLength(4);
    expect(shownTrades(rows, { market: "B", what: "all" })).toEqual([rows[1]]);
    expect(shownTrades(rows, { market: null, what: "long" })).toEqual([rows[0]]); // a liquidation is not a long of the person
    expect(shownTrades(rows, { market: null, what: "ended" })).toEqual([rows[2], rows[3]]);
  });
});

describe("history: export", () => {
  const named = (m: string) => (m === "A" ? { name: "RAY", per: 1n } : { name: '=HYPERLINK("x"),b', per: null });
  it("writes a line a trade, per token, with the value in dollars", () => {
    const [head, line] = tradesCsv([rows[0]!], named).split("\r\n");
    expect(head).toBe("time (UTC),market,side,what,tokens,price (USDC),value (USDC),transaction,market address");
    expect(line).toBe("2026-12-26T01:00:00.000Z,RAY,long,trade,2,1.5,3.00,sig,A");
  });
  it("a market's end says closed, as the page does, not the side of the trade that closed it", () => {
    const lines = tradesCsv([t({ kind: "wind_down_close", side: "short" }), t({ is_liquidation: true })], named).split("\r\n").slice(1).map((l) => l.split(",").slice(2, 4));
    expect(lines).toEqual([["closed", "market ended"], ["long", "liquidated"]]);
  });
  it("leaves unknown units empty and keeps a name from being a formula", () => {
    const line = tradesCsv([rows[1]!], named).split("\r\n")[1]!;
    expect(line).toBe(`2026-12-26T01:00:00.000Z,"'=HYPERLINK(""x""),b",short,trade,,,3.00,sig,B`);
  });
});
