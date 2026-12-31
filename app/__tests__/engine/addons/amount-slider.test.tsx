// @vitest-environment happy-dom
/** The slider for the amount of an order: 0 to 100 % of the money that can be used, one with the box, the four buttons and typing. What is sent is the amount in the box, to the cent. */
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
const item = () => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100_000n * U, roomSell: 100_000n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } }) as unknown as MarketItem;
type Cash = { amount: bigint } | undefined;
let sent: Cash[];
const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 100_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async (_w: unknown, cash: Cash) => { sent.push(cash); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (d = desk(), buys = true) => render(<SeatTicket it={item()} d={d} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.getByTestId(id).textContent!;
const slide = (x: number) => fireEvent.change(el("seat-money-share"), { target: { value: String(x) } }), money = (x: string) => fireEvent.change(el("seat-money"), { target: { value: x } }), stands = () => [el("seat-money").value, el("seat-money-share").value];
beforeEach(() => { sent = []; acc.wallet = Keypair.generate().publicKey; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("the slider for the amount", () => {
  it("runs from nothing to all of the money, puts its share in the box, and exactly that is sent", () => {
    show(); expect([el("seat-money-share").min, el("seat-money-share").max, ...stands()]).toEqual(["0", "100", "", "0"]);
    slide(1); expect(stands()).toEqual(["50", "1"]); expect(text("seat-pays")).toBe("$50.00");
    fireEvent.click(el("seat-submit")); expect(sent).toEqual([expect.objectContaining({ amount: 50n * U })]);
  });
  it("follows the four buttons and what is typed; only nothing is 0 and only all of it is 100", () => {
    show();
    for (const [p, box] of [[25, "1250"], [50, "2500"], [75, "3750"], [100, "5000"]] as const) { fireEvent.click(el(`seat-money-pct-${p}`)); expect(stands()).toEqual([box, String(p)]); }
    for (const [typed, at_] of [["1000", "20"], ["1", "1"], ["4999.99", "99"], ["5000", "100"], ["0", "0"], ["", "0"]] as const) { money(typed); expect(stands()).toEqual([typed, at_]); }
    money("6000"); expect(stands()).toEqual(["6000", "100"]); expect(el("seat-money-share").getAttribute("aria-valuetext")).toBe("more than you have"); expect(el("seat-submit").disabled).toBe(true);
  });
  it("back to nothing empties the box, and nothing can be sent", () => {
    show(); slide(40); expect(stands()).toEqual(["2000", "40"]); slide(0); expect(stands()).toEqual(["", "0"]); expect(el("seat-submit").disabled).toBe(true);
  });
  it("all of it is all of it, to the last cent of an odd balance; a share is cut to whole cents", () => {
    acc.tokenBalance = 33_337_777n; show(); slide(100); expect(stands()).toEqual(["33.33", "100"]); slide(33); expect(stands()).toEqual(["10.99", "33"]);
  });
  it("a balance that changes moves the slider and never the amount", () => {
    const r = show(); slide(20); expect(stands()).toEqual(["1000", "20"]); acc.tokenBalance = 2_000n * U; r.rerender(<SeatTicket it={item()} d={desk()} buys setBuys={() => {}} />); expect(stands()).toEqual(["1000", "50"]);
  });
  it("is off without money, without a wallet, and from the press until its answer", () => {
    acc.tokenBalance = 0n; show(); expect(el("seat-money-share").disabled).toBe(true); cleanup();
    acc.tokenBalance = null; show(); expect(el("seat-money-share").disabled).toBe(true); cleanup();
    acc.tokenBalance = 5_000n * U; show(); slide(1); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); expect(el("seat-money-share").disabled).toBe(true); expect(stands()).toEqual(["50", "1"]);
  });
});
