/** the entry price is shown only when the fills prove it; the after-order liquidation price is the SDK's own */
import { describe, expect, it } from "vitest";
import { liquidationPrice } from "@percolator/lean";
import { FILLS_LIMIT, averageEntry, netOf, sinceEntry, type Fill } from "@/lib/engine/entry";
import { FillGate, indexerComplete } from "@/hooks/lean/useEntryPrices";
import { afterOrder } from "@/lib/engine/after-order";
import { E6, MB, account, legSpec, market } from "./helpers/hedged";

const M = "market", U = 1_000_000n;
/** written oldest first, answered newest first like the indexer */
const fills = (...f: [number, number, Partial<Fill>?][]): Fill[] => f.map(([q, price, o], i) => ({ slab_address: M, side: q > 0 ? "long" as const : "short" as const, size: String(Math.round(Math.abs(q) * 1e6)), price, leg_index: 0, kind: "trade", is_liquidation: false, created_at: `2026-12-24T00:00:${String(i).padStart(2, "0")}Z`, ...o })).reverse();
const at = (f: Fill[], held: number) => { const e = averageEntry(f, M, BigInt(Math.round(held * 1e6))); return e === null ? null : Number(e) / 1e6; };

describe("averageEntry", () => {
  it("one fill, adding, reducing, turning round, and flat in between", () => {
    expect(at(fills([0.015, 48528.28435]), 0.015)).toBe(48528.28435);
    expect(at(fills([1, 100], [3, 120]), 4)).toBe(115);
    expect(at(fills([1, 100], [3, 120], [-2, 500]), 2)).toBe(115);
    expect(at(fills([1, 100], [-3, 90]), -2)).toBe(90);
    expect(at(fills([1, 100], [-1, 110], [-2, 80]), -2)).toBe(80);
  });
  it("no price when the fills do not add up to the position on chain", () => {
    // a new long whose fill is not indexed yet, after a short of the same size: the closing fill must not pass for the entry
    expect(at(fills([-0.01, 50_000], [0.01, 49_000]), 0.01)).toBeNull();
    expect(at(fills([1, 100]), 0.9)).toBeNull(); // cut by a liquidation of the other side
    expect(at([], 1)).toBeNull(); expect(averageEntry(undefined, M, U)).toBeNull();
    expect(at(fills([1, 100], [1, 100, { price: null }]), 2)).toBeNull();
    expect(at(fills([2, 100], [-1, 90, { is_liquidation: true }]), 1)).toBeNull();
    expect(at(fills([1, 100, { kind: "wind_down_close" }]), 1)).toBeNull();
  });
  it("other markets are left out, and a list that may be cut is not trusted", () => {
    expect(at([...fills([5, 7, { slab_address: "other" }]), ...fills([1, 100])], 1)).toBe(100);
    expect(at(Array.from({ length: FILLS_LIMIT }, (_, i) => fills([i ? 0 : 1, 100])[0]), 1)).toBeNull();
  });
  it("a buy and a sell in the same second have no known order: a dash, until the position was flat again", () => {
    const s = { created_at: "2026-12-24T01:00:00Z" };
    expect(at(fills([1, 100, s], [-1, 110, s], [1, 120, s]), 1)).toBeNull();
    expect(at(fills([1, 100, s], [1, 120, s]), 2)).toBe(110); // the same side: any order gives the same average
    expect(at(fills([1, 100, s], [-1, 110, s], [2, 90, { created_at: "2026-12-24T02:00:00Z" }]), 2)).toBe(90);
  });
  it("profit since entry, both sides", () => {
    expect(sinceEntry(2n * U, 100n * U, 110n * U)).toEqual({ pnl: 20n * U, bps: 1000n });
    expect(sinceEntry(-2n * U, 100n * U, 110n * U)).toEqual({ pnl: -20n * U, bps: -1000n });
  });
});

describe("afterOrder", () => {
  it("the devnet order of 24 Dec: $2.18 to open, liquidation where the chain then said", () => {
    const r = afterOrder({ held: 0n, buys: true, qty: 15_000n, px: 48_528_284_350n, mark: 48_431_421_500n, feeBps: 10n, mmBps: 500n, minMm: 0n, imBps: 1000n, equity: 500n * U, others: false });
    expect(Number(r.cost) / 1e6).toBeCloseTo(2.18, 2); expect(Number(r.liq) / 1e6).toBeCloseTo(16_045.67, 0);
  });
  it("agrees with the SDK's liquidation price over many single positions", () => {
    let seen = 0, s = 7; const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n;
    for (let k = 0; k < 400; k++) {
      const long = k % 2 === 0, qty = BigInt(10_000 + rnd(5_000_000)), mm = BigInt(200 + rnd(800)), worth = (qty * 100n * E6) / U, equity = (worth * BigInt(1200 + rnd(20_000))) / 10_000n;
      const need = (worth * mm + 9_999n) / 10_000n, m = market(1n, 100n * E6, { mmBps: mm, imBps: 1000n }); if (equity <= need) continue;
      const sdk = liquidationPrice(account(equity - need, [{ ...legSpec("MB"), side: long ? 1 : 2, rawBasis: qty, mm: need, im: need * 2n }]), new Map([[MB.toBase58(), m]]), 1_001n, MB);
      const { liq } = afterOrder({ held: 0n, buys: long, qty, px: 100n * E6, mark: 100n * E6, feeBps: 0n, mmBps: mm, minMm: 0n, imBps: 0n, equity, others: false });
      if (sdk === null || sdk <= 1n) { expect(liq === "none" || Number(liq) < 1e4).toBe(true); continue; }
      seen++; expect(Math.abs(Number(liq as bigint) / Number(sdk) - 1)).toBeLessThan(0.0005);
    }
    expect(seen).toBeGreaterThan(200);
  });
  it("says nothing it cannot know: no account, or a position elsewhere", () => {
    const o = { held: 0n, buys: true, qty: U, px: 101n * U, mark: 100n * U, feeBps: 10n, mmBps: 500n, minMm: 0n, imBps: 1000n };
    expect(afterOrder({ ...o, equity: null, others: false })).toEqual({ cost: 1_101_000n, liq: null });
    expect(afterOrder({ ...o, equity: 50n * U, others: true }).liq).toBeNull();
    expect(afterOrder({ ...o, equity: 500n * U, others: false }).liq).toBe("none");
  });
  it("no liquidation price for an order the account cannot carry", () => {
    const o = { held: 0n, buys: true, qty: U, px: 1000n * U, mark: 1000n * U, feeBps: 0n, mmBps: 500n, minMm: 0n, imBps: 1000n, others: false };
    for (const equity of [0n, 10n * U, 99n * U, -50n * U]) expect(afterOrder({ ...o, equity }).liq).toBeNull();
    expect(afterOrder({ ...o, buys: false, equity: -2000n * U }).liq).toBeNull();
    expect(afterOrder({ ...o, equity: 100n * U }).liq).not.toBeNull();
  });
  it("adding, reducing below and turning round use the size after the order; a small position uses the fixed smallest margin, like the SDK", () => {
    const o = { px: 100n * U, mark: 100n * U, feeBps: 0n, mmBps: 500n, minMm: 0n, imBps: 1000n, equity: 60n * U, others: false }, flat = (buys: boolean, qty: bigint) => afterOrder({ ...o, held: 0n, buys, qty }).liq;
    expect(afterOrder({ ...o, held: U, buys: true, qty: U }).liq).toBe(flat(true, 2n * U));
    expect(afterOrder({ ...o, held: 3n * U, buys: false, qty: U }).liq).toBe(flat(true, 2n * U));
    expect(afterOrder({ ...o, held: U, buys: false, qty: 3n * U }).liq).toBe(flat(false, 2n * U));
    const m = market(1n, 100n * E6, { mmBps: 500n, imBps: 1000n }), min = { ...m, minMm: 20n * U };
    const sdk = liquidationPrice(account(40n * U, [{ ...legSpec("MB"), side: 1, rawBasis: U, mm: 20n * U, im: 20n * U }]), new Map([[MB.toBase58(), min]]), 1_001n, MB)!;
    expect(Math.abs(Number(afterOrder({ ...o, held: 0n, buys: true, qty: U, minMm: 20n * U }).liq) / Number(sdk) - 1)).toBeLessThan(0.0005);
  });
});

describe("FillGate: fills that add up may still be old", () => {
  const see = (g: FillGate, held: bigint, f: Fill[] | null) => g.caughtUp("w:m", held, f ? f.length : null, f ? netOf(f, M) : null);
  const one = fills([1, 100]), all = fills([1, 100], [-1, 150], [1, 200]);
  it("close and open the same size again: a dash until both fills are there", () => {
    const g = new FillGate(); expect(see(g, U, one)).toBe(true);
    g.flat("w", new Set()); expect(see(g, U, one)).toBe(false); expect(see(g, U, fills([1, 100], [-1, 150]))).toBe(false);
    expect(see(g, U, all)).toBe(true); expect(see(g, U, all)).toBe(true);
  });
  it("a fill that arrives before the chain's answer does not lock the price away", () => {
    const g = new FillGate(), two = fills([1, 100], [1, 120]); see(g, U, one); expect(see(g, U, two)).toBe(false); expect(see(g, 2n * U, two)).toBe(true);
  });
  it("another wallet's positions are not touched", () => { const g = new FillGate(); see(g, U, one); g.flat("x", new Set()); expect(see(g, U, one)).toBe(true); });
  it("an indexer that is behind, skipped something or stopped is not trusted", () => {
    const h = { status: "ok", behind: false, skippedSignatures: 0, lastPassAgeSec: 43 };
    expect(indexerComplete(h)).toBe(true);
    for (const bad of [undefined, null, {}, { ...h, status: "degraded" }, { ...h, behind: true }, { ...h, skippedSignatures: 1 }, { ...h, lastPassAgeSec: 900 }]) expect(indexerComplete(bad)).toBe(false);
  });
});
