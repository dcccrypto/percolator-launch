/** Trade history rows from the indexer are cleaned before a table shows them. */
import { describe, it, expect } from "vitest";
import { cleanRows } from "@/components/lean/HistoryPanel";

describe("cleanRows: a malformed indexer answer never reaches the table", () => {
  it("keeps a wind-down row with a null price and maps its kind; an unknown kind is an ordinary trade", () => {
    const base = { tx_signature: "s", slab_address: "M", side: "short", size: "10", price: null, leg_index: 100003, created_at: "2026-12-21T00:00:00Z" };
    const out = cleanRows({ trades: [{ ...base, kind: "wind_down_close" }, { ...base, tx_signature: "t", kind: "something_new" }, { ...base, tx_signature: "u" }] });
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ kind: "wind_down_close", price: null });
    expect(out[1].kind).not.toBe("wind_down_close"); expect(out[2].kind).not.toBe("wind_down_close");
  });
  it("drops bad rows, keeps good ones, tolerates a non-array", () => {
    const good = { tx_signature: "s", slab_address: "M", side: "short", size: "10", price: 5, leg_index: 0, created_at: "2026-12-21T00:00:00Z" };
    const out = cleanRows({ trades: [good, null, { slab_address: 5 }, { ...good, size: "1.5", created_at: "not a date", price: "x", side: "weird", leg_index: 1 }] });
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ size: null, price: null, side: null, created_at: undefined });
    expect(cleanRows({ trades: "no" })).toEqual([]);
    expect(cleanRows(null)).toEqual([]);
  });
});
