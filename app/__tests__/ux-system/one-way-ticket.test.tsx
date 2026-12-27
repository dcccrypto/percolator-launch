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
import { formatUnits } from "@/lib/engine/units";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k();
const limitsOf = (lev: bigint) => ({ ...F, cfg: { ...F.cfg, ceilX100: lev, lLaunch: lev }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } });
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limitsOf(500n), limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = (o: { side?: "long" | "short"; size?: bigint; money?: bigint } = {}) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: o.money ?? 100n * U, capital: o.money ?? 100n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
type Sent = { qty: bigint; worst: bigint; buys: boolean; reduceOnly: boolean; money: bigint | null };
let sent: Sent[];
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async (w: Omit<Sent, "money">, first?: { amount: bigint }) => { sent.push({ ...w, money: first ? first.amount : null }); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, set = (id: string, value: string | number) => fireEvent.change(el(id), { target: { value: String(value) } }), press = (id: string) => fireEvent.click(el(id));
const size = () => Number(el("seat-size-input").value);
beforeEach(() => { sent = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

/** always the same 300 */
const dice = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };

describe("the money: the ticket before against this one, 300 random orders", () => {
  it("the same money, size or leverage, side and unit sign the same order and the same deposit; what the old one refused the new one only sends with money from the wallet", () => {
    const r = dice(1227), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!, between = (a: number, b: number) => a + r() * (b - a);
    const seen: Record<string, number> = {}, count = (x: string) => { seen[x] = (seen[x] ?? 0) + 1; };
    for (let i = 0; i < 300; i++) {
      const buys = r() < 0.5, noSeat = r() < 0.35, money = BigInt(Math.round(between(5, 900) * 1e6)), had = noSeat || r() < 0.35 ? 0n : BigInt(Math.round((Number(money) / 1e8) * between(0.1, 3) * 1e6)), side = pick(["long", "short"] as const);
      const off = BigInt(Math.round(between(-40, 40))), px = P + (P * off) / 10_000n, unitExp = pick([0, -3]), it0 = item({ unitExp, limitsInput: limitsOf(pick([100n, 200n, 500n])) });
      const v = noSeat ? null : view({ money, ...(had > 0n ? { size: had, side } : {}) }), mayTrade = !noSeat && r() < 0.7, wallet = BigInt(Math.round(between(0, 1500) * 1e6)); acc.tokenBalance = wallet;
      const put = noSeat ? between(5, Math.max(6, Number(wallet) / 1e6)).toFixed(pick([0, 2, 2, 6])) : null, inUsd = r() < 0.6, how = pick(["size", "size", "lever", "largest"] as const), x = Math.round(between(1, 5) * 10) / 10;
      const part = had > 0n && (side === "long") !== buys && r() < 0.5 ? Number(had) / 1e6 * between(0.05, 1) : null; // half of the orders on the other side only take out
      const typed = part !== null ? (inUsd ? (part * 100).toFixed(2) : (part * 10 ** -unitExp).toFixed(3)) : inUsd ? between(3, Number(noSeat ? Number(put) * 1e6 : money) / 1e6 * 5).toFixed(pick([0, 1, 2])) : between(0.05, Number(noSeat ? Number(put) * 1e6 : money) / 1e8 * 5 * 10 ** -unitExp).toFixed(3);
      const d = desk({ view: v, mayTrade, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U } });
      const adds = had === 0n || (side === "long") === buys;

      sent = []; const old = renderHook(() => useBefore({ it: it0, d, buys })); if (!inUsd) act(() => old.result.current.box.convert("", false));
      if (put) act(() => old.result.current.moneyBox.type(put));
      if (how === "lever" && adds && old.result.current.range) act(() => old.result.current.choose(x)); else if (how === "largest" && part === null && old.result.current.max) act(() => old.result.current.setQty(old.result.current.max!)); else act(() => old.result.current.box.type(typed));
      const want = old.result.current.size; act(() => old.result.current.send()); const before = [...sent]; old.unmount(); cleanup(); __forgetTypedForTest();

      sent = []; const now = renderHook(() => useSeatOrder({ it: it0, d, buys })); if (!inUsd) act(() => now.result.current.box.convert("", false));
      // the lever is the whole of the money here in the old ticket: the same money chosen here. With a position the old one spoke of all of it, so its size is typed
      const chosen = put ?? (how === "lever" && had === 0n ? formatUnits(money, 6, 6) : null); if (chosen) act(() => now.result.current.moneyBox.type(chosen));
      if (how === "lever" && had === 0n) { act(() => now.result.current.setLever(x)); expect(now.result.current.size, `order ${i}: the size that the slider makes`).toBe(want); } else act(() => now.result.current.box.type(want));
      const could = now.result.current; act(() => could.send()); const after = [...sent]; now.unmount(); cleanup(); __forgetTypedForTest();

      const name = `order ${i}: ${JSON.stringify({ buys, noSeat, had: `${had}`, side, put, how, want, x, mayTrade })}`;
      if (before.length > 0) { expect(after, name).toEqual(before); count(noSeat ? "first" : had === 0n ? "flat" : adds ? "adds" : before[0]!.reduceOnly ? "takes out" : "turns round"); }
      else { if (after.length > 0) { expect(noSeat, name).toBe(false); expect(after[0]!.money! > 0n && after[0]!.money! <= wallet, name).toBe(true); } count("refused before"); }
    }
    for (const x of ["first", "flat", "adds", "takes out", "turns round", "refused before"]) expect(seen[x] ?? 0, `${x} of ${JSON.stringify(seen)}`).toBeGreaterThan(9);
    expect(300 - seen["refused before"]!).toBeGreaterThan(180);
  });
});

describe("F39: money, then leverage, and the size comes out", () => {
  it("they stand in that order, each with its slider, and nothing is chosen for anybody", () => {
    show(); const all = [...document.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")!), at_ = (x: string) => all.indexOf(x);
    expect(at_("seat-money")).toBeLessThan(at_("seat-money-slider")); expect(at_("seat-money-slider")).toBeLessThan(at_("seat-lever")); expect(at_("seat-lever")).toBeLessThan(at_("seat-size-input")); expect(at_("seat-money")).toBeGreaterThan(-1);
    expect([el("seat-money").value, el("seat-size-input").value, el("seat-submit").disabled]).toEqual(["", "", true]);
  });
  it("the slider goes from nothing to all of what is free here and in the wallet; what is here goes first, the wallet adds the rest", () => {
    show(); set("seat-money-slider", 100); expect(el("seat-money").value).toBe("5100.00".replace(/\.00$/, "")); set("seat-money-slider", 0); expect([el("seat-money").value, el("seat-size-input").value]).toEqual(["", ""]);
    set("seat-money", "60"); expect(size()).toBeGreaterThan(59); expect(size()).toBeLessThan(60); expect(text("seat-submit")).toMatch(/^Long NEET/); press("seat-submit"); expect(sent[0]!.money).toBeNull(); cleanup(); __forgetTypedForTest();
    show(); set("seat-money", "160"); expect(text("seat-money-from")).toBe("$100.00 from here, $60.00 from your wallet"); expect(text("seat-submit")).toMatch(/^Deposit \$60\.00 and long NEET/); press("seat-submit"); expect(sent[1]!.money).toBe(60n * U);
    const cost = 160n * U - (sent[1]!.qty * P) / U; expect(cost).toBeGreaterThan(0n); expect(cost).toBeLessThan(2n * U); // 1x: the money less its fee and spread
  });
  it("leverage moves the size, a typed size moves the leverage and stays as typed", () => {
    show(desk({ view: null, mayTrade: false })); set("seat-money", "100"); const one = size(); set("seat-lever", 3); expect(size()).toBeGreaterThan(one * 2.95); expect(text("seat-lever-now")).toBe("3×");
    set("seat-size-input", "200"); expect(text("seat-lever-now")).toBe("2×"); expect(el("seat-lever").value).toBe("2"); set("seat-money", "50"); expect([el("seat-size-input").value, text("seat-lever-now")]).toEqual(["200", "4×"]);
  });
  it("a size alone says how much money it takes; money that is here and carries it is not topped up from the wallet", () => {
    show(desk({ view: null, mayTrade: false })); set("seat-size-input", "50"); const asks = Number(el("seat-money").value); expect(asks).toBeGreaterThan(50); expect(asks).toBeLessThan(51); press("seat-submit"); expect(sent[0]!.money).toBe(BigInt(Math.round(asks * 1e6))); cleanup(); __forgetTypedForTest();
    show(); set("seat-size-input", "300"); expect(text("seat-submit")).toMatch(/^Long NEET/); press("seat-submit"); expect(sent[1]!.money).toBeNull();
  });
  it("more than there is: said at the box, and nothing goes out", () => {
    show(); set("seat-money", "6000"); expect(text("seat-money-short")).toBe("You have $5,100.00 to use."); expect(el("seat-submit").disabled).toBe(true); press("seat-submit"); expect(sent).toEqual([]);
  });
  it("a wallet that was not read yet is asked for nothing", () => {
    acc.tokenBalance = null; show(desk({ view: null, mayTrade: false })); set("seat-money", "100"); expect(el("seat-submit").disabled).toBe(true); expect(text("seat-submit")).toContain("Reading your wallet"); press("seat-submit"); expect(sent).toEqual([]);
  });
  it("money that stands behind a position is not offered again", () => {
    const v = view({ side: "long", size: 3n * U }), free = freeOf(v.account as never, limitsOf(500n) as never, undefined as never)!; acc.tokenBalance = 0n; expect(free).toBeLessThan(100n * U);
    show(desk({ view: v })); press("seat-money-max"); expect(Math.abs(Number(el("seat-money").value) - Number(free) / 1e6)).toBeLessThan(0.011);
  });
  it("taking out is the same thought: how much of it, 0 to all, and all is all to the last unit", () => {
    const had = 1_234_567n; show(desk({ view: view({ side: "long", size: had }) }), item(), false);
    expect(screen.queryByTestId("seat-money")).toBeNull(); expect(screen.queryByTestId("seat-lever")).toBeNull(); expect(document.body.textContent).toContain("How much of your long");
    set("seat-share", 50); expect(size()).toBeCloseTo(Number((had * P) / U) / 2e6, 1); expect(text("seat-submit")).toMatch(/^Close \$.* of your long/);
    press("seat-share-100"); press("seat-submit"); expect(sent[0]).toMatchObject({ qty: had, reduceOnly: true, buys: false, money: null });
  });
});

describe("F40: no leverage now, said before anything is typed", () => {
  const none = (o: object, l = limitsOf(100n)) => { show(desk(), item({ limitsInput: l, ...o })); expect(el("seat-size-input").value).toBe(""); expect(screen.queryByTestId("seat-lever")).toBeNull(); return text("seat-lever-none"); };
  it("one sentence at the slider's place, with the reason and what would change it", () => {
    const said = none({}); expect(said).toMatch(/^No leverage here right now: .{20,}\.$/); expect(said).toMatch(/liquidity|1× at a time|recovers/); expect(said).not.toMatch(/\bx\b|\d[xX]\b/);
  });
  it("a full side: the same place says that, once", () => {
    expect(none({ coreState: { maxOi: 800_000n, oiLong: 800_000n, oiShort: 0n } }, limitsOf(500n))).toBe("No leverage here right now: this side of the market is full. More room opens as others close or as the vault grows.");
  });
  // the local chain, 27 Dec: a pool of $1,012 and $199 of room said "With $106.66 of your money it is 2×", and with $100 the slider ended at 1.4×
  it("the leverage that less money would get is what that money then gets", () => {
    show(desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 200n * U, minUsd: 5n * U } }), item({ limitsInput: limitsOf(200n) })); set("seat-money", "625"); const said = text("seat-lever-none")!; expect(said).toMatch(/can only take about \$(19\d|200) more/);
    const [, less, to] = /With \$([\d.]+) of your money it is ([\d.]+)×\.$/.exec(said)!; set("seat-money", less!); expect(text("seat-lever-max")).toBe(`${to}× now · market 2×`);
  });
  it("money that adds nothing to a position any more: the reason, an empty size and the button say so, and no most of $0.00", () => {
    show(desk({ view: view({ side: "long", size: 4_850_000n }) })); set("seat-money", "0.4");
    expect(text("seat-lever-none")).toBe("No leverage here right now: your position already uses all the leverage your money allows. Add money to make it larger."); expect([el("seat-size-input").value, text("seat-submit"), el("seat-submit").disabled]).toEqual(["", "More money needed", true]); expect(document.body.textContent).not.toContain("up to $0.");
  });
  it("a market with leverage has the slider and not the sentence", () => { show(); expect(screen.queryByTestId("seat-lever-none")).toBeNull(); expect(el("seat-lever").max).toBe("5"); });
  it("only this much money is too much for the room: the sentence says what less of it would get", () => {
    show(desk(), item({ coreState: { maxOi: 800_000n, oiLong: 0n, oiShort: 0n } })); set("seat-money", "100"); expect(text("seat-lever-none")).toMatch(/^No leverage here right now: this market can only take about \$80 more .* With \$1[67]\.\d\d of your money it is 5×\.$/);
  });
});
