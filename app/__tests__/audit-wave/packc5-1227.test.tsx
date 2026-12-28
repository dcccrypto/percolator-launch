// @vitest-environment happy-dom
/**
 * Pack C, round 4 (27 Dec, FAIL 7.4), what the order box offers it takes: it said "Put in $204.79" and refused that very amount, since the offer counted the side's room at the market's price and the
 * stop line at the servers'. 400 boxes by dice, made by the reviewer who found it, and the other figures of that box. On the real programs: packc5-1227.it.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { CALM_MS, SeatTicket } from "@/components/lean/addons/SeatTicket";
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
  trade: async (w: Omit<Sent, "money">, first?: { amount: bigint }) => { sent.push({ ...w, money: first ? first.amount : null }); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, set = (id: string, value: string | number) => fireEvent.change(el(id), { target: { value: String(value) } }), press = (id: string) => fireEvent.click(el(id));
const size = () => Number(el("seat-size-input").value), worthShown = () => Number((text("seat-size") ?? "").split("≈")[0]!.replace(/[^0-9.]/g, ""));
beforeEach(() => { sent = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

/** always the same 300 */
const dice = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };


describe("1: the box by dice", () => {
  it("a thin vault: what of the money opens nothing is said, the leverage is the true one, and size, cost and the rest add up to what is put in (judge 28 Dec, N2)", () => {
    const thin = (had: bigint) => { const size = (had * U * U) / P, l = limitsOf(200n); return { d: desk({ view: view({ money: (had * U * 3n) / 4n, size }) }), it: item({ limitsInput: { ...l, lpEquity: 250n * U, lpSigned: -size, market: { ...l.market, oiLong: size, oiShort: size } } }) }; }, $ = (t: string | null) => Number(/\$([\d.,]+)/.exec(t ?? "")?.[1]?.replace(/,/g, ""));
    for (const [had, money, lev] of [[140n, 120, "0.8×"], [180n, 64, "0.7×"]] as const) {
      const c = thin(had); show(c.d, c.it); set("seat-money", money); expect(text("seat-lever-now")).toBe(lev); expect(text("seat-lever-none-short")).toMatch(new RegExp(`^Only ${lev} now`)); expect(text("seat-stays")).toMatch(/opens nothing/);
      expect($(text("seat-size")) + $(text("seat-cost")) + $(text("seat-stays"))).toBeCloseTo(money, 1); press("seat-submit"); expect(sent.at(-1)!.money).toBe(BigInt(money) * U); cleanup(); __forgetTypedForTest();
    }
    show(); set("seat-money", 100); expect(text("seat-stays")).toBeNull(); expect(text("seat-lever-now")).toBe("1×");
  });
  it("what stands on the page is what is signed; 'Put in X' is taken and more is not", () => {
    const r = dice(9173), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!, between = (a: number, b: number) => a + r() * (b - a);
    const seen: Record<string, number> = {}, count = (x: string) => { seen[x] = (seen[x] ?? 0) + 1; }, bad: string[] = [], $ = (t: string | null) => BigInt(Math.round(Number((t ?? "0").split("≈")[0]!.replace(/[^0-9.]/g, "")) * 1e6));
    let clock = performance.now(); const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    for (let i = 0; i < 400; i++) {
      const kind = pick(["first", "flat", "adds"] as const), buys = r() < 0.5, side = buys ? "long" : "short", money = BigInt(Math.round(between(1, 600) * 1e6)), had = kind === "adds" ? BigInt(Math.round((Number(money) / 1e8) * between(0.1, 1.5) * 1e6)) : 0n;
      const px = P + (P * BigInt(Math.round(between(-60, 60)))) / 10_000n, capUsd = BigInt(Math.round(between(0, 1) < 0.6 ? between(6, 400) : 10_000)) * U, maxOi = pick([0n, 0n, BigInt(Math.round(between(0.05, 6) * 1e6))]);
      const it0 = item({ limitsInput: limitsOf(pick([100n, 200n, 500n])), ...(maxOi ? { coreState: { maxOi, oiLong: 0n, oiShort: 0n } } : {}) }), v = kind === "first" ? null : view({ money, ...(had ? { size: had, side } : {}) }); acc.tokenBalance = BigInt(Math.round(between(20, 2000) * 1e6));
      const d = desk({ view: v, mayTrade: kind !== "first", lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd, minUsd: 5n * U } }), typed = between(5, 900).toFixed(pick([0, 2, 5])), x = Math.round(between(1, 5) * 10) / 10;
      const name = `#${i} ${JSON.stringify({ kind, buys, money: `${money}`, had: `${had}`, px: `${px}`, capUsd: `${capUsd}`, maxOi: `${maxOi}`, typed, x, wallet: `${acc.tokenBalance}` })}`;
      sent = []; show(d, it0, buys); set("seat-money", typed); if (screen.queryByTestId("seat-lever")) set("seat-lever", x);
      const rest = screen.queryByTestId("seat-use-all"); if (rest) { count("all of it offered"); fireEvent.click(rest); clock += CALM_MS; if (sent.length) bad.push(`OFFER SENT ${name}`); if (screen.queryByTestId("seat-use-all")) bad.push(`OFFERED AGAIN ${name}`); }
      let less = screen.queryByTestId("seat-use-less");
      if (less) { count("less offered"); const say = less.textContent!; fireEvent.click(less); clock += CALM_MS; /* a press within that time is the second tap of a double tap */ if (el("seat-submit").disabled) bad.push(`LESS REFUSED ${say} -> ${text("seat-submit")} / ${text("seat-stop")} ${name}`); else { const v0 = el("seat-money").value, up = (Number(v0) * 1.03 + 0.05).toFixed(2); const lev = text("seat-lever-now"), sz = text("seat-size"); set("seat-money", up); if (screen.queryByTestId("seat-submit") && !el("seat-submit").disabled) count("3 % more also taken"); void lev; void sz; set("seat-money", v0); } }
      if (!el("seat-submit").disabled) {
        const pays = $(text("seat-pays")), size_ = $(text("seat-size")), liq = text("seat-liq"), btn = text("seat-submit")!; press("seat-submit"); const s = sent[0]!; count("sent " + kind);
        if ((s.money ?? 0n) !== pays) bad.push(`PAYS shown ${pays} signed ${s.money} ${name}`);
        const base = basePrice([px, px, px], P, buys), val = (s.qty * base) / U; if (val - size_ > 10_000n || size_ - val > 10_000n) bad.push(`SIZE shown ${size_} signed ${val} ${name}`);
        if (s.worst && (buys ? s.worst < base : s.worst > base)) bad.push(`WORST ${s.worst} ${name}`); if (!btn.includes(text("seat-size")!.split("≈")[0]!.trim())) bad.push(`BUTTON ${btn} vs ${text("seat-size")} ${name}`);
        if (s.money !== null && (s.money > acc.tokenBalance! || s.money % 10_000n)) bad.push(`MONEY ${s.money} ${name}`); void liq;
      } else count("off: " + (text("seat-submit") ?? "").replace(/[\d.,]+/g, "N"));
      cleanup(); __forgetTypedForTest();
    }
    now.mockRestore(); expect(seen["less offered"]).toBeGreaterThan(20); expect(seen["all of it offered"]).toBeGreaterThan(20); expect(bad).toEqual([]);
  }, 60_000);
});

describe("1: a new market: $200 a side, the servers above the market's own price", () => {
  it.each([true, false])("buys=%s", (buys) => { const out: string[] = [];
    for (const g of [0, 20, 40, 50, 60, 70, 80, 95]) {
      const px = buys ? P + (P * BigInt(g)) / 10_000n : P - (P * BigInt(g)) / 10_000n, d = () => desk({ view: null, mayTrade: false, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 200n * U, minUsd: 5n * U } }), it0 = item({ limitsInput: limitsOf(500n) });
      show(d(), it0, buys); set("seat-money", "500"); const less = screen.queryByTestId("seat-use-less"), said = text("seat-stop"), room = text("seat-room"); if (less) fireEvent.click(less); const a = `${less?.textContent ?? "no button"} -> ${el("seat-submit").disabled ? "OFF: " + text("seat-submit") + " / " + text("seat-stop")!.slice(0, 60) : "ON: " + text("seat-submit")}`; cleanup(); __forgetTypedForTest();
      show(d(), it0, buys); set("seat-money", "100"); set("seat-lever", el("seat-lever").max); const b = `$100 at the slider's end ${el("seat-lever").max}x size ${text("seat-size")} -> ${el("seat-submit").disabled ? "OFF: " + text("seat-submit") : "ON"}`; cleanup(); __forgetTypedForTest();
      out.push(`gap ${g} bps | room ${room} | ${said?.slice(0, 70)} | ${a} | ${b}`);
    } expect(out.filter((x) => x.includes("OFF"))).toEqual([]); });
});

describe("3: a close out of the order box", () => {
  const FIGS = ["seat-gets", "seat-worst", "seat-expected", "seat-cost"], figs = () => FIGS.map((x) => `${x}=${text(x)}`), held = { address: at, slot: 1000n, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 1_000n * U, capital: 1_000n * U, lockedMargin: 0n, positions: [{ side: "long", size: 10n * U, notional: 10n * P, pnl: 0n }] } };
  const page = (px: bigint, busy: string | null, buys = false) => <SeatTicket it={item({ markPrice: px })} d={desk({ busy, view: held, comes: (q: bigint, at_: bigint) => ({ out: (q * at_) / U, owed: 0n }), trade: () => new Promise(() => {}), lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U } })} buys={buys} setBuys={() => {}} />;
  it("its figures are those of the press until it is over", () => {
    const { rerender } = render(page(P, null)); press("seat-share-50"); const was = figs(); expect(was[0]).toMatch(/\$/); press("seat-submit");
    rerender(page((P * 90n) / 100n, "close")); expect(figs()).toEqual(was); rerender(page((P * 90n) / 100n, null)); expect(figs()).not.toEqual(was);
  });
  it("a close pressed beside the position holds nothing still here: what is typed meanwhile stands", () => {
    const { rerender } = render(page(P, null, true)); rerender(page(P, "close", true)); set("seat-money", "123"); expect(el("seat-money").value).toBe("123");
  });
});
