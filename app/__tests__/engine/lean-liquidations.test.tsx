/** Public journey 22 Dec: /analytics showed no liquidation although the indexer had one; it was older than the latest 500 events of every kind. */
import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const trade = (i: number) => ({ signature: `t${i}`, kind: "fill", slab_address: "M", detail: { op: "Trade" }, created_at: "2026-12-22T00:00:00Z" });
const liq = { signature: "L1", kind: "unresolved_fill", slab_address: "M", detail: { op: "Liquidate", portfolios: ["P1"] }, created_at: "2026-12-20T00:00:00Z" };
vi.mock("@/hooks/lean/useLeanIndexer", () => ({
  // like the indexer: without a kind, the latest N of everything (here all trades); by kind, only that kind
  useIndexerEvents: (f: { kind?: string; limit?: number }) => ({
    rows: f.kind === "unresolved_fill" ? [liq, { ...trade(0), kind: "unresolved_fill" }] : f.kind ? [] : Array.from({ length: f.limit ?? 100 }, (_, i) => trade(i)),
    error: null, enabled: true,
  }),
  useIndexerTrades: () => ({ rows: [], error: null, enabled: true }),
}));

import { useLiquidations } from "@/components/lean/app/shared";

describe("useLiquidations", () => {
  it("finds a liquidation older than the latest events of every kind", () => {
    const { result } = renderHook(() => useLiquidations({}));
    expect(result.current.rows?.map((r) => r.signature)).toEqual(["L1"]);
  });
  it("filters by portfolio", () => {
    expect(renderHook(() => useLiquidations({ portfolio: "P1" })).result.current.rows?.length).toBe(1);
    expect(renderHook(() => useLiquidations({ portfolio: "P2" })).result.current.rows?.length).toBe(0);
  });
});
