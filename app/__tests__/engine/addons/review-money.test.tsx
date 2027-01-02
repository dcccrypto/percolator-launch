// @vitest-environment happy-dom
/** Cases an independent read of the money figures found (25 Dec): turning a position round, room counted at the mark, the pool's own position, an unknown fee, funding on a list read, small sizes. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { leverRange, opening, whyNoMore, type Lever } from "@/lib/engine/addons/seat/leverage";
import { tokenQtyText } from "@/lib/engine/per-token";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, F = fixtureLimits, P = F.market.markPrice, at = Keypair.generate().publicKey;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n, spreadBps: 100n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, usersLong: 0n, usersShort: 0n, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
let sent: { qty: bigint; buys: boolean }[];
const view = (o: { side?: "long" | "short"; size?: bigint; money?: bigint } = {}) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: o.money ?? 100n * U, capital: o.money ?? 100n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}, prices = [P, P, P], capUsd = 10_000n * U) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices, capUsd, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async (w: { qty: bigint; buys: boolean }) => { sent.push(w); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
const set = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });
/** more money than the room of the side takes at 1x: the order is then the largest there is */
const press = (money: string) => { set("seat-money", money); fireEvent.click(el("seat-submit")); return sent[0]!; };
const TOO_FAR = "Too much to turn round now. Try a smaller amount, or close first.";
/** the most, to the cent, that the box takes on the other side of a position */
const mostTaken = (): string => { let lo = 1, hi = 9_000_00; while (hi - lo > 1) { const mid = (lo + hi) >> 1; set("seat-size-input", (mid / 100).toFixed(2)); if (el("seat-submit").disabled) hi = mid; else lo = mid; } return (lo / 100).toFixed(2); };
beforeEach(() => { sent = []; acc.wallet = Keypair.generate().publicKey; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("turning a position round", () => {
  it("the most offered is one the program takes: the close is paid at its price, the new side needs its margin; the figures are shown", () => {
    show(desk({ view: view({ side: "long", size: U }) }), item(), false);
    expect(screen.queryByTestId("seat-lever")).toBeNull(); // closing has no leverage
    // a size nobody could carry is refused without a figure; the most that the box takes is pressed then
    set("seat-size-input", "9000"); expect(text("seat-stop")).toBe(TOO_FAR); set("seat-size-input", mostTaken()); fireEvent.click(el("seat-submit"));
    const { qty } = sent[0]!, px = (P * 9_900n) / 10_000n, opened = qty - U;
    expect(opened).toBeGreaterThan(U);
    const left = 100n * U - (opened * px * 10n) / (U * 10_000n) - (qty * (P - px)) / U;
    expect(left).toBeGreaterThanOrEqual((opened * P) / U / 5n);
    expect(document.body.textContent).toMatch(/opens a \$[\d,.]+ short at [45](\.\d)?×\./); expect(text("seat-margin")).toMatch(/\$\d/); expect(text("seat-liq")).not.toBe("–"); expect(text("seat-stop")).toBeNull();
  });
});

describe("what the old page showed and is back", () => {
  it("what closing everything comes to, and where the liquidation price moves to when adding", async () => {
    const { put, __forgetEntriesForTest } = await import("@/lib/engine/addons/seat/entry");
    const seatView = view({ side: "long", size: U }), market = { status: 0, markPrice: (P * 110n) / 100n, kLong: 1n << 62n, kShort: 1n << 62n, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U };
    const held = { ...seatView, seat: { ...seatView.seat, seq: 3n }, core: { market }, account: { ...seatView.account, positions: [{ ...seatView.account.positions[0]!, health: { liqPrice: null } }] } };
    put(at.toBase58(), { seq: 3n, held: U, cost: U * P });
    show(desk({ view: held }, [market.markPrice, market.markPrice, market.markPrice]), item({ markPrice: market.markPrice }));
    // bought at $100, the price is $110: $10 less the $0.10 fee; the position was not opened with the side's counter known
    expect(text("seat-close-result")).toBe("All of it: about $9.90 before funding");
    set("seat-money", "100"); expect(text("seat-liq")).toMatch(/^None → \$/); expect(screen.queryByTestId("seat-liq-why")).toBeNull();
    __forgetEntriesForTest();
  });
  it("no liquidation price: \"None\" and why, once also where a position had none before; what cannot be told is a dash", () => {
    const at_ = (money: bigint, health: object) => { const v = view({ side: "long", size: U, money }); show(desk({ view: { ...v, account: { ...v.account, positions: [{ ...v.account.positions[0]!, health }] } } })); set("seat-money", "100"); };
    at_(500n * U, { liqPrice: null, liquidatable: false, status: "ok" }); expect(text("seat-liq")).toBe("None"); expect(screen.getByTestId("seat-liq-why")).toBeTruthy(); cleanup(); __forgetTypedForTest();
    at_(50n * U, { liqPrice: null, liquidatable: false, status: "ok" }); expect(text("seat-liq")).toMatch(/^None → \$/); expect(screen.queryByTestId("seat-liq-why")).toBeNull(); cleanup(); __forgetTypedForTest();
    at_(50n * U, { liqPrice: null, liquidatable: false, status: "unknown" }); expect(text("seat-liq")).toMatch(/^– → \$/);
  });
});

describe("the room is the program's: all of a side after the fill, at the mark", () => {
  it("servers below the mark, a sell at the cap: no more than the cap at the mark", () => {
    const low = (P * 9_910n) / 10_000n;
    show(desk({ view: view({ money: 1_000n * U }) }, [low, low, low], 500n * U), item(), false);
    // $1,000 is more than the room takes at 1x, and the page says so here as it does with the servers at the mark (27 Dec: it did not, and half of the money would have bought nothing)
    set("seat-money", "1000"); const fits = /Put in \$([\d.]+) or less/.exec(document.body.textContent!)![1]!; expect(el("seat-submit").disabled).toBe(true);
    const { qty } = press(fits); expect((qty * P) / U).toBeLessThanOrEqual(500n * U); expect((qty * P) / U).toBeGreaterThan(490n * U);
  });
  it("what the pool itself holds on that side does not take up the room: the order closes it", () => {
    const pool = { ...limits, lpSigned: 5n * U, market: { ...limits.market, oiLong: 5n * U, oiShort: 5n * U }, cfg: { ...limits.cfg, rcShort: 5n * U } };
    show(desk({ view: view({ money: 1_000n * U }) }, [P, P, P], 1_000n * U), item({ limitsInput: pool }));
    const { qty } = press("1000"); expect((qty * P) / U).toBeGreaterThan(990n * U); expect(text("seat-stop")).toBeNull();
  });
});

describe("nothing unknown is shown as nothing", () => {
  it("without the market's fee there is no cost, no leverage and no opening", () => {
    show(desk(), item({ margins: undefined })); set("seat-money", "50");
    expect([text("seat-cost"), text("seat-cost-parts"), text("seat-expected")]).toEqual(["–", "–", "–"]); expect(screen.queryByTestId("seat-lever")).toBeNull();
    expect(text("seat-stop")).toBe("Loading this market's fee, wait a few seconds."); expect(el("seat-submit").disabled).toBe(true);
  });
  it("an order the program would refuse is stopped, not sent with dashes", () => {
    // opening: money that makes no order is named, and nothing can be pressed
    show(); set("seat-money", "4"); expect(text("seat-stop")).toBe("The smallest order here is $5.00. Put in a little more."); expect(el("seat-submit").disabled).toBe(true); cleanup(); __forgetTypedForTest();
    // the only size that is still typed: on the other side of a position. A little past the most is stopped
    show(desk({ view: view({ side: "long", size: U }) }), item(), false); const max = Number(mostTaken());
    set("seat-size-input", (max * 1.009).toFixed(2)); expect(text("seat-stop")).toBe(TOO_FAR); expect(el("seat-submit").disabled).toBe(true);
  });
  it("a size below one token keeps its digits", () => { expect([tokenQtyText(50n, 1n), tokenQtyText(1_234_567n, 1n)]).toEqual(["0.00005", "1.2345"]); });
});

describe("the program's own size limit and the words", () => {
  const lever = (o: Partial<Lever> = {}): Lever => ({ limits, mark: P, base: P, capUsd: null, held: 0n, buys: true, money: 100n * U, feeBps: 10n, ...o });
  it("Core's largest open interest is not passed", () => { const r = leverRange(lever({ room: 2n * U })); expect(r.most).toBe(2n * U); expect(opening(lever({ room: 2n * U }), 2n * U + 1n)).toBeNull(); });
  it("a holder at the limit is not told the money is too little for any position", () => {
    const l = lever({ held: 6n * U }); expect(leverRange(l).most).toBe(0n); expect(whyNoMore(l, 0n)).toBe("Your position already uses all the leverage your money allows. Add money to make it larger.");
  });
});
