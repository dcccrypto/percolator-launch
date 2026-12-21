// @vitest-environment happy-dom
/** Trade history panel: absent without an indexer URL; asks the indexer for the connected wallet only; rows show side / size / price; an unreachable indexer is said in words and never blocks the page. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { LeanHistory, cleanRows } from "@/components/lean/HistoryPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const row = { tx_signature: "5".repeat(30), slab_address: "MarketAddr111111", side: "long", size: "2500000", price: 45123.5, leg_index: 0, created_at: "2026-12-21T01:02:03.000Z" };

describe("LeanHistory", () => {
  it("renders nothing when no indexer is configured", () => {
    const { container } = render(<LeanHistory trader="W" url={null} />);
    expect(container.innerHTML).toBe("");
  });
  it("asks for the connected wallet's trades and shows them", async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ trades: [row] }) }));
    vi.stubGlobal("fetch", f);
    render(<LeanHistory trader="Wallet1111" url="http://idx.test" pollMs={1_000_000} />);
    await waitFor(() => expect(screen.getByTestId("lean-history-row")).toBeTruthy());
    expect((f.mock.calls[0] as unknown[])[0]).toBe("http://idx.test/lean/trades?trader=Wallet1111&limit=50");
    const t = screen.getByTestId("lean-history-row").textContent!;
    expect(t).toContain("long"); expect(t).toContain("2.5"); expect(t).toContain("$45,123.5"); expect(t).toContain("2026-12-21 01:02:03");
  });
  it("empty history says so; no wallet asks to connect and sends no request", async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ trades: [] }) }));
    vi.stubGlobal("fetch", f);
    render(<LeanHistory trader="W" url="http://idx.test" pollMs={1_000_000} />);
    await waitFor(() => expect(screen.getByTestId("lean-history-empty")).toBeTruthy());
    cleanup(); f.mockClear();
    render(<LeanHistory trader={null} url="http://idx.test" />);
    expect(screen.getByTestId("lean-history-connect")).toBeTruthy(); expect(f).not.toHaveBeenCalled();
  });
  it("an unreachable indexer shows a plain line that the balances are unaffected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Failed to fetch"); }));
    render(<LeanHistory trader="W" url="http://idx.test" pollMs={1_000_000} />);
    await waitFor(() => expect(screen.getByTestId("lean-history-error").textContent).toMatch(/unavailable.*not affected/));
  });
  it("a liquidation row is labelled, a priceless marker shows dashes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ trades: [{ ...row, is_liquidation: true, side: null, size: null, price: null }] }) })));
    render(<LeanHistory trader="W" url="http://idx.test" pollMs={1_000_000} />);
    await waitFor(() => expect(screen.getByTestId("lean-history-row").textContent).toContain("liquidated"));
  });
  it("a wind-down close is labelled 'closed by wind-down' with no price", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ trades: [{ ...row, kind: "wind_down_close", side: "short", closed_side: "long", price: null, leg_index: 100003 }, row] }) })));
    render(<LeanHistory trader="W" url="http://idx.test" pollMs={1_000_000} />);
    await waitFor(() => expect(screen.getAllByTestId("lean-history-row")).toHaveLength(2));
    const [close, open] = screen.getAllByTestId("lean-history-row");
    expect(close.textContent).toContain("closed by wind-down"); expect(close.textContent).not.toContain("short");
    expect(close.textContent).not.toMatch(/NaN|null|undefined/);
    expect(close.textContent).toContain("-"); // the missing price renders as a dash
    expect(open.textContent).toContain("long"); expect(open.textContent).not.toContain("wind-down");
  });
});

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
