// @vitest-environment happy-dom
/**
 * What the order box tells the ruler, and the figures it takes apart: they are those of the order itself (useSeatOrder), put at another price or another leverage, never a second formula.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { useSeatOrder } from "@/components/lean/addons/seat-ticket/order";
import { shownOrder } from "@/components/lean/addons/seat-ticket/tell";
import { boxPrice, costParts, fundingHour, liqWords, worthAt } from "@/components/lean/addons/seat-ticket/figures";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limits, limits: { spreadBps: 100n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = (o: { side?: "long" | "short"; size?: bigint; money?: bigint; liq?: bigint | null } = {}) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at, seq: 1n }, account: { equity: o.money ?? 100n * U, capital: o.money ?? 100n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n, health: { liqPrice: o.liq ?? null } }] : [] } });
const desk = (o: object = {}) => ({ view: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, busy: null, status: null, trade: async () => true, ...o }) as unknown as SeatDesk;
const order = (buys: boolean, d = desk(), it0 = item()) => renderHook(() => useSeatOrder({ it: it0, d, buys })).result;
const typed = (r: ReturnType<typeof order>, money: string, x = 1) => { act(() => r.current.moneyBox.type(money)); act(() => r.current.setLever(x)); return r.current; };
const usdOf = (px: bigint) => Number(px) / 1e6;
beforeEach(() => { acc.wallet = k(); acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("the ruler shows the order of the box", () => {
  for (const [buys, x] of [[true, 3], [false, 3], [true, 1], [false, 1], [true, 4.5]] as const) it(`${buys ? "long" : "short"} at ${x}x: its fill, its liquidation, and the money at a price`, () => {
    const it0 = item(), r = order(buys), o = typed(r, "100", x), s = shownOrder(it0, buys, o).order;
    expect([s.market, s.side, s.stage]).toEqual([at.toBase58(), buys ? "long" : "short", "typed"]);
    expect(s.entry).toEqual({ price: usdOf(o.cost!.px), text: boxPrice(o.cost!.px, 1n) });
    // at the price now: the money that is left behind the order, its cost paid
    expect(s.haveAt!(usdOf(P))).toBe(o.after!.left); expect(o.after!.left).toBeLessThan(100n * U);
    if (o.liq === "none") { expect([buys, x]).toEqual([true, 1]); expect(s.liq).toBe("none"); return; }
    expect(s.liq).toEqual({ price: usdOf(o.liq as bigint), text: liqWords(o.liq, P, 1n) });
    // two functions that know nothing of each other meet: just before the liquidation (after-order.ts) there is as much left as the position must have there (10 % and the quarter up to 20 % for a pool of a token)
    const liq = o.liq as bigint, near = liq + (buys ? 1n : -1n), left = s.haveAt!(usdOf(near))!, must = (o.q! * liq * (it0.limitsInput!.book ? 1_250n : 1_000n)) / (U * 10_000n);
    expect(Math.abs(Number(left - must))).toBeLessThan(5_000); // half a cent
    expect(s.haveAt!(usdOf(liq))).toBeNull(); expect(s.haveAt!(0)).toBeNull();
    // a price that goes the right way by a tenth is a tenth of the position
    const good = (P * (buys ? 110n : 90n)) / 100n; expect(Math.abs(Number(s.haveAt!(usdOf(good))! - o.after!.left - (o.q! * P) / (10n * U)))).toBeLessThan(5);
  });
  it("another leverage on the flag is what the box says once it is set, and setting it moves the box", () => {
    const r = order(true), o = typed(r, "100", 2), it0 = item(), s = shownOrder(it0, true, o).order, there = s.lever!.liqAt(4);
    expect([s.lever!.value, s.lever!.max]).toEqual([2, o.range!.max]); act(() => s.lever!.set(4));
    const now = shownOrder(it0, true, r.current).order; expect(now.lever!.value).toBe(4); expect((now.liq as { price: number }).price).toBe(there);
  });
  it("adding: the money and the size are those of the whole position", () => {
    const d = desk({ view: view({ side: "long", size: U }) }), o = typed(order(true, d), "50", 2), s = shownOrder(item(), true, o).order;
    expect(s.stage).toBe("typed"); expect(s.haveAt!(usdOf(P))).toBe(o.all!.left); expect(s.haveAt!(usdOf(P * 2n))! - s.haveAt!(usdOf(P))!).toBe(((U + o.q!) * P) / U);
  });
  it("turning round: what is left is the other side, of the size that opens", () => {
    const d = desk({ view: view({ side: "long", size: U / 2n }) }), r = order(false, d); act(() => r.current.typeSize("120")); const o = r.current, s = shownOrder(item(), false, o).order;
    expect([s.side, s.stage]).toEqual(["short", "typed"]); expect(o.added).toBeGreaterThan(0n); expect(o.added).toBeLessThan(o.q!);
    const lower = (P * 9n) / 10n; expect(s.haveAt!(usdOf(lower))! - s.haveAt!(usdOf(P))!).toBe((-o.added * (lower - P)) / U);
  });
  it("nothing typed: the position that is there, at what the program's own trade pays; taking a part out shows it too", () => {
    const comes = vi.fn((_q: bigint, px: bigint) => ({ out: px, owed: 7n })), liq = P / 2n, d = desk({ view: view({ side: "long", size: U, liq }), comes }), r = order(true, d), s = shownOrder(item(), true, r.current).order;
    expect([s.stage, s.side, s.lever]).toEqual(["held", "long", null]); expect(s.liq).toMatchObject({ price: usdOf(liq) }); expect(s.haveAt!(usdOf(P))).toBe(P + 7n); expect(comes).toHaveBeenCalledWith(U, P); expect(s.haveAt!(usdOf(liq))).toBeNull();
    s.haveAt!(usdOf(P)); expect(comes).toHaveBeenCalledTimes(1);
    cleanup(); const other = order(false, d); act(() => other.current.typeSize("20")); expect(shownOrder(item(), false, other.current).order).toMatchObject({ stage: "held", side: "long" });
  });
  it("nothing typed and nothing held: neither price nor money, and a key that stays while nothing changes", () => {
    const r = order(true), a = shownOrder(item(), true, r.current), b = shownOrder(item(), true, r.current);
    expect(a.order).toMatchObject({ stage: "none", entry: null, liq: null, haveAt: null }); expect(a.key).toBe(b.key); typed(r, "100"); expect(shownOrder(item(), true, r.current).key).not.toBe(a.key);
  });
  it("too much for the room: as for the money that fits", () => {
    const d = desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 200n * U, minUsd: 5n * U } }), r = order(false, d), o = typed(r, "1500"), s = shownOrder(item(), false, o).order, less = o.moneyBox.less!;
    expect(less).toBeLessThan(250n * U); act(() => r.current.moneyBox.type(String(Number(less) / 1e6))); const fits = shownOrder(item(), false, r.current).order;
    expect(s.stage).toBe("typed"); expect(s.liq).toEqual(fits.liq); expect(s.entry).toEqual(fits.entry); expect(s.haveAt!(usdOf(P))).toBe(fits.haveAt!(usdOf(P)));
  });
});

describe("the cost in its parts", () => {
  it("they add up to the cost to the atom, for a long, a short, a crowded side, a price that is not caught up, and turning round", () => {
    let crowded = 0, gaps = 0;
    for (const buys of [true, false]) for (const money of ["20", "100", "900", "2500"]) for (const off of [0n, 40n, -40n]) {
      const px = P + (P * off) / 10_000n, d = desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 3_000n * U, minUsd: 5n * U } }), o = typed(order(buys, d), money, 2); if (!o.cost || !o.q) { cleanup(); __forgetTypedForTest(); continue; }
      const parts = costParts(o.cost, { base: o.base, qty: o.q, added: o.added, mark: P, feeBps: 10n });
      expect(parts.reduce((n, p) => n + p.usd, 0n)).toBe(o.cost.usd); for (const p of parts) if (p.id !== "gap") expect(p.usd).toBeGreaterThanOrEqual(0n);
      if (parts[1]!.usd > 0n) crowded++; if (parts[3]!.usd !== 0n) gaps++; cleanup(); __forgetTypedForTest();
    }
    expect(crowded).toBeGreaterThan(0); expect(gaps).toBeGreaterThan(0);
  });
});

describe("small figures", () => {
  it("funding of an hour: who pays by the sign of the rate, for the size", () => {
    const f = { kind: "relay", rateE6: 800n }, it0 = item({ funding: f }), pays = fundingHour(it0, true, 1_000n * U) as bigint;
    expect(pays).toBeGreaterThan(0n); expect(fundingHour(it0, false, 1_000n * U)).toBe(-pays); expect(fundingHour(item({ funding: { ...f, rateE6: -800n } }), true, 1_000n * U)).toBeLessThan(0n);
    expect(fundingHour(item(), true, U)).toBe("none");
  });
  it("a liquidation is never written as a zero", () => { expect(liqWords("none", P, 1n)).toBe("never"); expect(liqWords(null, P, 1n)).toBe("–"); expect(liqWords(P / 200n, P, 1n)).toBe("near 0"); });
  it("past the liquidation nothing is said", () => { expect(worthAt({ held: U, left: 10n * U, mark: P, liq: P / 2n }, P / 2n)).toBeNull(); expect(worthAt({ held: -U, left: 10n * U, mark: P, liq: P * 2n }, P * 3n)).toBeNull(); });
});

describe("a liquidation price is rounded towards the price now", () => {
  it("never reads further away than it is, on both sides, for every size of price", () => {
    let r = 77; const rnd = () => (r = (r * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    for (let i = 0; i < 2_000; i++) { const now = BigInt(Math.round(10 ** (5 + rnd() * 5))), liq = (now * BigInt(Math.round((rnd() < 0.5 ? 0.2 + rnd() * 0.79 : 1.01 + rnd()) * 1e6))) / U, t = liqWords(liq, now, 1n), v = Number(t.replace(/,/g, "")), real = Number(liq) / 1e6;
      if (liq <= now) expect(v, `${liq} ${now} ${t}`).toBeGreaterThanOrEqual(real * (1 - 1e-9)); else expect(v, `${liq} ${now} ${t}`).toBeLessThanOrEqual(real * (1 + 1e-9)); expect(Math.abs(v / real - 1)).toBeLessThan(0.0011); }
  });
});
