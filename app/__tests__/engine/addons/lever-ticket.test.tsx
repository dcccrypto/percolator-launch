// @vitest-environment happy-dom
/** The leverage slider of the order box: money x leverage is the size (no size is typed to open), the money moves the size, and liquidation price and margin follow. Numbers checked by hand (5x market, spread 0.20 %, fee 0.10 %). */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, F = fixtureLimits, P = F.market.markPrice, at = Keypair.generate().publicKey;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
let sent: { qty: bigint }[];
const view = (o: { side?: "long" | "short"; size?: bigint } = {}) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async (w: { qty: bigint }) => { sent.push(w); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.getByTestId(id).textContent!, num = (id: string) => Number(text(id).replace(/[^0-9.]/g, ""));
const slide = (x: number) => fireEvent.change(el("seat-lever"), { target: { value: String(x) } }), money = (x: string) => fireEvent.change(el("seat-money"), { target: { value: x } });
/** the position that money and leverage make, in dollars, as the figures say it */
const size = () => Number(text("seat-size").split("≈")[0]!.replace(/[^0-9.]/g, ""));
beforeEach(() => { sent = []; acc.wallet = Keypair.generate().publicKey; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("the leverage slider", () => {
  it("goes from 1x to what the market takes, sets the size, and says where the position would be closed", () => {
    show(); expect([el("seat-lever").min, el("seat-lever").max]).toEqual(["1", "5"]); expect(text("seat-liq")).toBe("–"); expect(text("seat-size")).toBe("–"); expect(screen.queryByTestId("seat-size-input")).toBeNull();
    money("100"); expect(text("seat-lever-now")).toBe("1×"); expect(size()).toBeCloseTo(99.7, 0); slide(2);
    expect(text("seat-lever-now")).toBe("2×"); expect(size()).toBeGreaterThan(198); expect(size()).toBeLessThan(200);
    // $100 less $0.60 of spread and fee behind about $199 of position, closed at 10 %: (199 - 99.4) / (1.99 x 0.9) = about $55.6
    expect(num("seat-margin")).toBeCloseTo(99.4, 0); expect(num("seat-liq")).toBeGreaterThan(55); expect(num("seat-liq")).toBeLessThan(56.2);
    slide(4); expect(text("seat-lever-now")).toBe("4×"); expect(num("seat-liq")).toBeGreaterThan(82); expect(num("seat-liq")).toBeLessThan(84);
    expect(screen.queryByTestId("seat-stop")).toBeNull();
  });
  it("on a token's market the close line is a quarter of the way up: the price is nearer", () => {
    show(desk(), item({ limitsInput: { ...limits, book: { loss: 0n, closeWinners: false } } })); money("100"); slide(4);
    // 12.5 %: (397 - 98.8) / (3.97 x 0.875) = about $85.8
    expect(num("seat-liq")).toBeGreaterThan(85); expect(num("seat-liq")).toBeLessThan(86.6);
  });
  it("little room is said as room, not as a lower maximum", () => {
    show(desk(), item({ coreState: { maxOi: 800_000n, oiLong: 0n, oiShort: 0n } }));
    money("50"); slide(5); expect(text("seat-lever-why-button")).toBe("this side has room for $80 why?"); fireEvent.click(el("seat-lever-why-button")); expect(text("seat-lever-why")).toMatch(/can only take about \$80 more/); expect(text("seat-lever-max")).toMatch(/^1\.6× now · market 5×$/);
    // with room, the reason comes when the slider is at its end, not before
    cleanup(); __forgetTypedForTest(); show(); money("100"); expect(screen.queryByTestId("seat-lever-why-button")).toBeNull(); slide(5); expect([text("seat-lever-max"), text("seat-lever-why-button")]).toEqual(["market 5×", "this market's limit why?"]);
  });
  it("with an empty box: the leverage that was chosen, 1x until then; with a position it is the leverage of what is added, and the figure beside the added size says what all of it comes to", () => {
    show(); expect(text("seat-lever-now")).toBe("1×"); slide(3); expect(text("seat-lever-now")).toBe("3×"); expect(text("seat-size")).toBe("–"); cleanup(); __forgetTypedForTest();
    show(desk({ view: view({ size: (60n * U * U) / P }) })); expect(screen.getByTestId("seat-lever-block").textContent).toContain("Leverage of what you add");
    money("20"); slide(2); expect(text("seat-lever-now")).toBe("2×"); expect(text("seat-size-all")).toMatch(/^\$\d+\.\d\d$/); expect(screen.getByTestId("seat-size-all").parentElement!.textContent).toMatch(/0\.8×$/); /* the wallet's $20 stands behind it too */ expect(document.body.textContent).toContain("Adds to your position");
  });
  it("short: the price above", () => { show(desk(), item(), false); money("100"); slide(3); expect(text("seat-lever-now")).toBe("3×"); expect(num("seat-liq")).toBeGreaterThan(120); expect(num("seat-liq")).toBeLessThan(122); });
  it("the largest order is one the program carries after its own costs, by the slider, and the reason is shown there", () => {
    show(); money("100"); slide(5); expect(text("seat-lever-now")).toBe("5×"); expect(text("seat-lever-why-button")).toBe("this market's limit why?"); fireEvent.click(el("seat-lever-why-button")); expect(text("seat-lever-why")).toBe("5x is the most this market allows.");
    fireEvent.click(el("seat-submit")); const q = sent[0]!.qty, px = (P * 10_020n) / 10_000n;
    const left = 100n * U - (q * px * 10n) / (U * 10_000n) - (q * (px - P)) / U; expect(left).toBeGreaterThanOrEqual((q * P) / U / 5n);
    expect(q).toBeGreaterThan(4_890_000n);
  });
  it("first trade: more money, same leverage, larger size", () => {
    show(desk({ view: null })); money("100"); slide(2); const a = size();
    money("300"); expect(size()).toBeGreaterThan(a * 2.99); expect(size()).toBeLessThan(a * 3.01); expect(text("seat-lever-now")).toBe("2×");
  });
  it("closing has no leverage; without a wallet the same boxes can be tried, up to the market's limit", () => {
    show(desk({ view: view({ side: "long", size: U }) }), item(), false); expect(screen.queryByTestId("seat-lever")).toBeNull(); expect(screen.queryByTestId("seat-lever-none")).toBeNull(); cleanup(); __forgetTypedForTest();
    acc.wallet = null; show(desk({ view: null })); expect(text("seat-lever-max")).toBe("market 5×"); money("100"); slide(2); expect(size()).toBeGreaterThan(198);
  });
});
