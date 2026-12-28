// @vitest-environment happy-dom
/**
 * F39 and F40 (Squid, 27 Dec): one way to think, money x leverage = size, the same boxes for the first order and for adding, a share of the position for taking out; and a market that allows no
 * leverage now says so before anything is typed. The money rule: the same order signs the same amounts as with the ticket before (helpers/ticket-before/order.ts is that ticket's logic, frozen).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useSeatOrder } from "@/components/lean/addons/seat-ticket/order";
import { useSeatOrder as useBefore } from "../engine/helpers/ticket-before/order";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import { tokensPer, toUnits } from "@/lib/engine/per-token";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k();
const limitsOf = (lev: bigint) => ({ ...F, cfg: { ...F.cfg, ceilX100: lev, lLaunch: lev }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } });
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limitsOf(500n), limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = (o: { side?: "long" | "short"; size?: bigint; money?: bigint } = {}) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: o.money ?? 100n * U, capital: o.money ?? 100n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
type Sent = { qty: bigint; worst: bigint; buys: boolean; reduceOnly: boolean; money: bigint | null };
let sent: Sent[];
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async ({ of: _of, ...w }: Omit<Sent, "money"> & { of?: bigint }, first?: { amount: bigint }) => { sent.push({ ...w, money: first ? first.amount : null }); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, set = (id: string, value: string | number) => fireEvent.change(el(id), { target: { value: String(value) } }), press = (id: string) => fireEvent.click(el(id));
const size = () => Number(el("seat-size-input").value), worthShown = () => Number((text("seat-size") ?? "").split("≈")[0]!.replace(/[^0-9.]/g, ""));
beforeEach(() => { sent = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

/** always the same 300 */
const dice = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };

describe("the money: the ticket before against this one, 300 random orders", () => {
  // Openings: the same money and leverage sign what the ticket before signed (first orders, and a flat seat with money in it). The other side: the same typed or shared size signs the same order.
  // Documented differences, each counted and checked on its own: sub-cent amounts are cut to the cent; adding beside a position takes the whole amount from the wallet; on the other side a rest
  // under a cent, or an overshoot under the smallest order, is all of it.
  it("openings by money and leverage, the other side by size or share, sign the same order and the same deposit", () => {
    const r = dice(1227), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!, between = (a: number, b: number) => a + r() * (b - a);
    const seen: Record<string, number> = {}, count = (x: string) => { seen[x] = (seen[x] ?? 0) + 1; };
    const cut = (t: string) => t.replace(/(\.\d\d)\d+$/, "$1"), MIN = 5n * U;
    for (let i = 0; i < 300; i++) {
      const kind = pick(["first", "flat", "adds", "other", "other"] as const), noSeat = kind === "first", buys = r() < 0.5, side = kind === "other" ? (buys ? "short" : "long") : buys ? "long" : "short";
      const money = BigInt(Math.round(between(5, 900) * 100)) * 10_000n, had = kind === "adds" || kind === "other" ? BigInt(Math.round((Number(money) / 1e8) * between(0.1, 3) * 1e6)) : 0n;
      const off = BigInt(Math.round(between(-40, 40))), px = P + (P * off) / 10_000n, prices = [px, px, px], unitExp = pick([0, -3]), it0 = item({ unitExp, limitsInput: limitsOf(pick([100n, 200n, 500n])) });
      const v = noSeat ? null : view({ money, ...(had > 0n ? { size: had, side } : {}) }), mayTrade = !noSeat && r() < 0.7, wallet = BigInt(Math.round(between(0, 1500) * 1e6)); acc.tokenBalance = wallet;
      const d = desk({ view: v, mayTrade, lane: { alive: 3, away: false, slot: 1000n, prices, capUsd: 10_000n * U, minUsd: MIN } });
      // the lever only goes from 1 to 5, in tenths
      const x = Math.round(between(1, 5) * 10) / 10;
      // some first orders are more than the wallet holds, or less than the smallest order: both tickets refuse them
      const put = noSeat ? pick([between(5, Math.max(6, Number(wallet) / 1e6)), between(5, Math.max(6, Number(wallet) / 1e6)), between(5, Math.max(6, Number(wallet) / 1e6)), Number(wallet) / 1e6 + between(1, 50), between(1, 4)]).toFixed(pick([0, 2, 2, 6])) : kind === "flat" ? formatUnits(money, 6, 2) : between(5, 400).toFixed(pick([0, 2, 6]));
      const name = () => `order ${i}: ${JSON.stringify({ kind, buys, had: `${had}`, money: `${money}`, put, x, mayTrade, wallet: `${wallet}`, px: `${px}` })}`;
      const reset = () => { cleanup(); __forgetTypedForTest(); };

      if (kind !== "other") {
        sent = []; const now = renderHook(() => useSeatOrder({ it: it0, d, buys })); act(() => now.result.current.moneyBox.type(put)); act(() => now.result.current.setLever(x));
        const made = now.result.current.size; act(() => now.result.current.send()); const after = [...sent]; now.unmount(); reset();
        if (kind === "adds") {
          // no old order to compare with: it took the margin that was there. Now the whole amount, in cents, comes from the wallet
          if (after.length > 0) { const m = BigInt(Math.round(Number(cut(put)) * 1e6)); expect(after[0], name()).toMatchObject({ money: m, reduceOnly: false, buys }); expect(m <= wallet, name()).toBe(true); expect((after[0]!.qty * px) / U, name()).toBeLessThan(m * 5n); count("adds"); } else count("adds refused");
          continue;
        }
        if (cut(put) !== put) count("sub-cent put");
        sent = []; const old = renderHook(() => useBefore({ it: it0, d, buys }));
        if (noSeat) act(() => old.result.current.moneyBox.type(cut(put)));
        if (old.result.current.range) act(() => old.result.current.choose(x));
        const want = old.result.current.size; act(() => old.result.current.send()); const before = [...sent]; old.unmount(); reset();
        expect(after, name()).toEqual(before);
        if (before.length > 0) { expect(made, name()).toBe(want); count(kind); } else count("opening refused");
        continue;
      }

      const how = pick(["size", "size", "share", "largest", "near all", "near all"] as const), inUsd = how === "near all" || r() < 0.6, held = Number(had) / 1e6;
      const base = basePrice(prices, P, buys), worth = (q: bigint) => (q * base) / U;
      // "near all": within cents or a few dollars of the position, on both sides of it
      const near = (Number(worth(had)) / 1e6 + (r() < 0.5 ? between(-0.009, 0.009) : between(0.02, 4.9))).toFixed(pick([2, 6]));
      const part = r() < 0.5 ? held * between(0.05, 1) : held * between(1, 3);
      let typed = how === "near all" ? near : inUsd ? (part * 100).toFixed(pick([0, 2])) : (part * 10 ** -unitExp).toFixed(3);
      const units = <T extends { box: { convert: (t: string, usd: boolean) => void } }>(h: { current: T }) => { if (!inUsd) act(() => h.current.box.convert("", false)); };

      sent = []; const now = renderHook(() => useSeatOrder({ it: it0, d, buys })); units(now.result);
      const share = how === "share" ? pick([25, 50, 75, 100, 100, 100]) : null;
      if (share !== null) { act(() => now.result.current.takeShare(share)); typed = now.result.current.size; }
      else if (how === "largest" && now.result.current.max) { typed = inUsd ? formatUnits(worth(now.result.current.max), 6, 2) : ""; if (typed) act(() => now.result.current.typeSize(typed)); else { act(() => now.result.current.takeShare(100)); typed = now.result.current.size; act(() => now.result.current.typeSize(typed)); } }
      else act(() => now.result.current.typeSize(typed));
      act(() => now.result.current.send()); const after = [...sent]; now.unmount(); reset();
      sent = []; const old = renderHook(() => useBefore({ it: it0, d, buys })); units(old.result); act(() => old.result.current.box.type(typed)); act(() => old.result.current.send()); const before = [...sent]; old.unmount(); reset();

      const entered = parseUnits(typed, 6)!, asked = inUsd ? (entered * U) / base : toUnits(entered, tokensPer(it0))!;
      const snaps = asked > had ? worth(asked - had) < MIN : asked > 0n && worth(had - asked) < 10_000n;
      if (share === 100) { if (after.length > 0) expect(after[0], name()).toMatchObject({ qty: had, reduceOnly: true, money: mayTrade ? null : 0n }); else expect(before, name()).toEqual([]); count("share of all"); }
      else if (snaps && asked !== had) { if (after.length > 0) { expect(after[0], name()).toMatchObject({ qty: had, reduceOnly: true, money: mayTrade ? null : 0n }); count(asked > had ? "overshoot is all" : "rest is all"); } else expect(before, name()).toEqual([]); }
      else { expect(after, `${name()} ${how} ${typed}`).toEqual(before); if (before.length > 0) { count(before[0]!.reduceOnly ? "takes out" : "turns round"); if (share !== null) count("shared"); } else count("other refused"); }
    }
    for (const x of ["first", "flat", "adds", "takes out", "turns round", "shared", "share of all", "rest is all", "overshoot is all", "sub-cent put", "opening refused"]) expect(seen[x] ?? 0, `${x} of ${JSON.stringify(seen)}`).toBeGreaterThan(5);
    for (const x of ["first", "flat", "takes out", "turns round"]) expect(seen[x] ?? 0, `${x} of ${JSON.stringify(seen)}`).toBeGreaterThan(9);
  });
});

describe("F39: money, then leverage, and the size comes out", () => {
  it("they stand in that order, nothing is chosen for anybody, and there is no size box to open with", () => {
    show(); const all = [...document.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")!), at_ = (x: string) => all.indexOf(x);
    expect(at_("seat-money")).toBeGreaterThan(-1); expect(at_("seat-money")).toBeLessThan(at_("seat-lever")); expect(at_("seat-lever")).toBeLessThan(at_("seat-size"));
    for (const x of ["seat-size-input", "seat-size-unit", "seat-size-max", "seat-money-slider"]) expect(screen.queryByTestId(x), x).toBeNull();
    expect([el("seat-money").value, text("seat-size"), text("seat-pays"), el("seat-submit").disabled]).toEqual(["", "–", "–", true]); expect(text("seat-submit")).toContain("Enter an amount");
  });
  it("money that waits here goes first and the wallet adds the rest, and both are said", () => {
    show(); expect(document.body.textContent).toContain("Wallet $5,000.00"); expect(document.body.textContent).toContain("$100.00 waits here and is used first");
    press("seat-money-pct-100"); expect(el("seat-money").value).toBe("5100");
    set("seat-money", "60"); expect(worthShown()).toBeGreaterThan(59); expect(worthShown()).toBeLessThan(60); expect(text("seat-submit")).toMatch(/^Buy \$59\.\d\d NEET/); expect(text("seat-pays")).toBe("$0.00"); press("seat-submit"); expect(sent[0]!.money).toBeNull(); cleanup(); __forgetTypedForTest();
    show(); set("seat-money", "160"); expect(text("seat-pays")).toBe("$60.00"); expect(text("seat-submit")).toMatch(/^Buy \$\d+\.\d\d NEET/); press("seat-submit"); expect(sent[1]!.money).toBe(60n * U);
    const cost = 160n * U - (sent[1]!.qty * P) / U; expect(cost).toBeGreaterThan(0n); expect(cost).toBeLessThan(2n * U); // 1x: the money less its fee and spread
  });
  it("leverage and money move the size", () => {
    show(desk({ view: null, mayTrade: false })); set("seat-money", "100"); const one = worthShown(); set("seat-lever", 3); expect(worthShown()).toBeGreaterThan(one * 2.95); expect(text("seat-lever-now")).toBe("3×");
    set("seat-money", "200"); expect(worthShown()).toBeGreaterThan(one * 5.9); expect(text("seat-lever-now")).toBe("3×");
  });
  it("more than there is: said at the box, and nothing goes out", () => {
    show(); set("seat-money", "6000"); expect(text("seat-money-short")).toBe("You have $5,100.00 to use."); expect(el("seat-submit").disabled).toBe(true); expect(text("seat-submit")).toContain("Not enough in your wallet"); press("seat-submit"); expect(sent).toEqual([]);
  });
  it("a wallet that was not read yet is asked for nothing", () => {
    acc.tokenBalance = null; show(desk({ view: null, mayTrade: false })); set("seat-money", "100"); expect(el("seat-submit").disabled).toBe(true); expect(text("seat-submit")).toContain("Reading your wallet"); press("seat-submit"); expect(sent).toEqual([]);
  });
  it("money that stands behind a position is not used for adding: the whole amount comes from the wallet", () => {
    acc.tokenBalance = 50n * U; show(desk({ view: view({ side: "long", size: 3n * U / 10n }) })); expect(document.body.textContent).not.toContain("waits here"); press("seat-money-pct-100"); expect(el("seat-money").value).toBe("50");
    expect(text("seat-pays")).toBe("$50.00"); press("seat-submit"); expect(sent[0]).toMatchObject({ money: 50n * U, reduceOnly: false, buys: true });
  });
  it("taking out is the same thought: how much of it, 0 to all, and all is all to the last unit", () => {
    const had = 1_234_567n; show(desk({ view: view({ side: "long", size: had }) }), item(), false);
    expect(screen.queryByTestId("seat-money")).toBeNull(); expect(screen.queryByTestId("seat-lever")).toBeNull(); expect(document.body.textContent).toContain("How much of your long");
    set("seat-share", 50); expect(size()).toBeCloseTo(Number((had * P) / U) / 2e6, 1); expect(text("seat-submit")).toMatch(/^Close \$.* of your long/);
    press("seat-share-100"); press("seat-submit"); expect(sent[0]).toMatchObject({ qty: had, reduceOnly: true, buys: false, money: null });
  });
});

describe("All, typed sizes, zero and a moving price", () => {
  const had = 1_234_567n, one = (1_000_000n * U) / P, small = { lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 1n * U } };
  it("All pressed, then 1 typed: the order is one dollar's worth and not the whole position", () => {
    show(desk({ view: view({ side: "long", size: had }), ...small }), item(), false); press("seat-size-max"); set("seat-size-input", "1"); press("seat-submit");
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ qty: one, reduceOnly: true, buys: false });
  });
  it.each([105n, 95n])("All pressed, and then the price moves by a twentieth (to %s hundredths): it is still all of it, never less and never a turn to the other side", (to) => {
    const at_ = (px: bigint) => desk({ view: view({ side: "long", size: had }), lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: U } }), page = (px: bigint) => <SeatTicket it={item({ markPrice: px })} d={at_(px)} buys={false} setBuys={() => {}} />, { rerender } = render(page(P));
    press("seat-size-max"); rerender(page((P * to) / 100n)); expect(screen.queryByTestId("seat-flip")).toBeNull();
    // the dollars on the button jumped: a tap that was on its way sends nothing (press-guard-1228), and the next one closes all of it
    press("seat-submit"); expect(sent).toEqual([]); const later = performance.now() + 700, now = vi.spyOn(performance, "now").mockImplementation(() => later); press("seat-submit"); now.mockRestore(); expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ qty: had, reduceOnly: true, buys: false });
  });
  it("All pressed by one wallet: nothing of it applies to the next wallet's other position", () => {
    const a = desk({ view: view({ side: "long", size: had }) }), page = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys={false} setBuys={() => {}} />, { rerender } = render(page(a));
    press("seat-size-max"); const shown = el("seat-size-input").value; expect(shown).toBe("123.45");
    const other = 3n * had; acc.wallet = k(); rerender(page(desk({ view: view({ side: "long", size: other }) })));
    // what nobody has pressed stays in the box; it is that number now, not "all"
    expect(el("seat-size-input").value).toBe(shown); press("seat-submit");
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ qty: (123_450_000n * U) / P, reduceOnly: true }); expect(sent[0]!.qty).toBeLessThan(other / 2n);
    expect(el("seat-share").value).not.toBe("100");
  });
  it("the position's value typed a cent up closes all of it and does not turn it round", () => {
    show(desk({ view: view({ side: "long", size: had }) }), item(), false); const up = ((((had * P) / U) / 10_000n + 1n) * 10_000n);
    expect(up * U / P).toBeGreaterThan(had); set("seat-size-input", formatUnits(up, 6, 2)); expect(screen.queryByTestId("seat-flip")).toBeNull(); expect(text("seat-submit")).toMatch(/^Close \$123\.46 of your long/);
    press("seat-submit"); expect(sent[0]).toMatchObject({ qty: had, reduceOnly: true, buys: false, money: null });
  });
  it("0 is no amount: nothing goes out and the button asks for one", () => {
    for (const v of [null, view()]) {
      show(desk({ view: v, mayTrade: v !== null })); set("seat-money", "0"); expect(el("seat-submit").disabled).toBe(true); expect(text("seat-submit")).toBe("Enter an amount"); press("seat-submit"); expect(sent).toEqual([]); cleanup(); __forgetTypedForTest();
    }
  });
  it("a price that moves during a press changes neither the button's words nor the amount", () => {
    const trade = vi.fn(() => new Promise<boolean>(() => {})), at_ = (px: bigint, busy: "buy" | null) => desk({ view: null, mayTrade: false, busy, trade, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U } });
    const page = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys setBuys={() => {}} />, { rerender } = render(page(at_(P, null))), words = () => el("seat-submit").querySelector("span > span")!.textContent;
    set("seat-money", "100"); set("seat-lever", 2); const said = words(), pays = text("seat-pays"); expect(said).toMatch(/^Buy \$1\d\d\.\d\d NEET$/);
    press("seat-submit"); expect(trade).toHaveBeenCalledTimes(1);
    for (const px of [(P * 103n) / 100n, (P * 97n) / 100n]) { rerender(page(at_(px, "buy"))); expect([words(), el("seat-money").value, text("seat-pays")]).toEqual([said, "100", pays]); }
  });
});

describe("F40: no leverage now, said before anything is typed", () => {
  const none = (o: object, l = limitsOf(100n)) => { show(desk(), item({ limitsInput: l, ...o })); expect(text("seat-size")).toBe("–"); expect(screen.queryByTestId("seat-lever")).toBeNull(); return text("seat-lever-none"); };
  it("one sentence at the slider's place, with the reason and what would change it", () => {
    const said = none({}); expect(said).toMatch(/^No leverage here right now: .{20,}\.$/); expect(said).toMatch(/liquidity|1× at a time|recovers/); expect(said).not.toMatch(/\bx\b|\d[xX]\b/);
  });
  it("a full side: the same place says that, once", () => {
    expect(none({ coreState: { maxOi: 800_000n, oiLong: 800_000n, oiShort: 0n } }, limitsOf(500n))).toBe("No leverage here right now: this side of the market is full. More room opens only when others close.");
  });
  // the local chain, 27 Dec: a pool of $1,012 and $199 of room said "With $106.66 of your money it is 2×", and with $100 the slider ended at 1.4×
  it("the leverage that less money would get is what that money then gets", () => {
    show(desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 200n * U, minUsd: 5n * U } }), item({ limitsInput: limitsOf(200n) })); set("seat-money", "625"); const said = text("seat-lever-none")!; expect(said).toMatch(/can only take about \$(19\d|200) more/);
    const [, less, to] = /With \$([\d.]+) of your money it is ([\d.]+)×\.$/.exec(said)!; set("seat-money", less!); expect([to, text("seat-lever-max")]).toEqual(["2", "market 2×"]); // all that the market gives, so "now" is not said beside it
  });
  it("money that adds nothing to a position any more: the reason, an empty size and the button say so, and no most of $0.00", () => {
    show(desk({ view: view({ side: "long", size: 4_850_000n }) })); set("seat-money", "0.4");
    expect(text("seat-lever-none")).toBe("No leverage here right now: your position already uses all the leverage your money allows. Add money to make it larger."); expect([text("seat-size"), text("seat-submit"), el("seat-submit").disabled]).toEqual(["–", "Smallest order $5.00", true]); expect(document.body.textContent).not.toContain("up to $0.");
  });
  it("a market with leverage has the slider and not the sentence", () => { show(); expect(screen.queryByTestId("seat-lever-none")).toBeNull(); expect(el("seat-lever").max).toBe("5"); });
  it("only this much money is too much for the room: the sentence says what less of it would get", () => {
    show(desk(), item({ coreState: { maxOi: 800_000n, oiLong: 0n, oiShort: 0n } })); set("seat-money", "100"); expect(text("seat-lever-none")).toMatch(/^No leverage here right now: this market can only take about \$80 more .* With \$1[67]\.\d\d of your money it is 5×\.$/);
  });
});
