// @vitest-environment happy-dom
/**
 * The screens of resting orders: the Orders panel in every state, the TP/SL dialog, the Limit section and the "Take profit / Stop loss" fold of a market order, and the order box with them.
 * The desk behind them (hooks/lean/addons/useResting) is a stand-in made by the preview fixtures; the real one is tested with three scripted servers in resting-desk.test.ts.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import "@testing-library/jest-dom";
const acc = vi.hoisted(() => ({ wallet: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, tokenBalance: 5_000_000_000n, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { OpenOrdersPanel } from "@/components/lean/addons/resting/OpenOrdersPanel";
import { TpSlDialog, type TpSlPosition } from "@/components/lean/addons/resting/TpSlDialog";
import { LimitSection } from "@/components/lean/addons/resting/TicketResting";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { STATES, fixtureView } from "@/app/dev-preview/resting/fixtures";
import type { RestingView } from "@/hooks/lean/addons/useResting";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { Wish } from "@/lib/engine/addons/seat/resting";
import { REST_AWAY, STOP_NOT_GUARANTEE } from "@/lib/engine/addons/seat/resting";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n;
const view = (state: string, o: Partial<RestingView> = {}, mark?: bigint): RestingView => ({ ...fixtureView(state, undefined, mark), ...o });
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
const btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement;
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("Orders panel", () => {
  it("waiting 3/3: a row for each, in plain words (Stop loss, Take profit, Limit order), held 3/3, a Cancel on each, and the stop is never shown without its warning", () => {
    render(<OpenOrdersPanel rest={view("waiting")} asset="NEET" connected />);
    const rows = screen.getAllByTestId("rest-row"); expect(rows).toHaveLength(3);
    expect(rows.map((r) => within(r).getByTestId("rest-kind").textContent)).toEqual(["Stop loss", "Take profit", "Limit order"]);
    expect(rows.map((r) => within(r).getByTestId("rest-held").textContent)).toEqual(["3/3", "3/3", "3/3"]);
    expect(within(rows[0]).getByTestId("rest-where").textContent).toMatch(/≤ \$27\.00/); expect(within(rows[1]).getByTestId("rest-where").textContent).toMatch(/≥ \$36\.00/); expect(within(rows[2]).getByTestId("rest-where").textContent).toBe("$28.50");
    expect(within(rows[0]).getByTestId("rest-worst").textContent).toBe("$25.65");
    expect(screen.getAllByTestId("rest-cancel")).toHaveLength(3);
    expect(screen.getAllByText(/A stop is not a guarantee\./).length).toBeGreaterThan(0); expect(screen.getByTestId("rest-panel").textContent).toContain(STOP_NOT_GUARANTEE.replace(/^A stop is not a guarantee\.\s*/, ""));
    expect(screen.getByTestId("rest-panel").textContent).not.toMatch(/resting/i);
  });
  it("price reached, filled, ended because the position closed: the state says it", () => {
    const r = render(<OpenOrdersPanel rest={view("reached")} asset="NEET" connected />); expect(screen.getAllByTestId("rest-state")[0].textContent).toBe("Price reached. Making sure it holds."); r.unmount();
    const f = render(<OpenOrdersPanel rest={view("filled")} asset="NEET" connected />); expect(screen.getAllByTestId("rest-state").map((x) => x.textContent)).toEqual(["Filled.", "Ended: the position is closed."]); expect(screen.queryAllByTestId("rest-cancel")).toHaveLength(0); f.unmount();
    render(<OpenOrdersPanel rest={view("ended")} asset="NEET" connected />); expect(screen.getAllByTestId("rest-state").every((x) => x.textContent === "Ended: the position is closed.")).toBe(true); expect(screen.queryByTestId("rest-cancel-all")).toBeNull();
  });
  it("cancelled on 2 of 3: the row says which and that it is final, with no button; the other order is still cancellable", () => {
    render(<OpenOrdersPanel rest={view("cancelled")} asset="NEET" connected />);
    const [first, second] = screen.getAllByTestId("rest-row"); expect(within(first).getByTestId("rest-cancel-note").textContent).toMatch(/Cancelled on 2 of 3 servers\. Final, unless a server lies.*servers 1 and 2/); expect(within(first).queryByTestId("rest-cancel")).toBeNull(); expect(within(first).getByTestId("rest-held").textContent).toBe("2/3");
    expect(within(second).getByTestId("rest-cancel")).toBeEnabled();
  });
  it("Cancel button states: calls cancel(id); spins on its own row and disables the others; after a cancel that is not final: try again, or cancel with the wallet", () => {
    const cancel = vi.fn(async () => ({ tone: "good" as const, text: "" })), chain = vi.fn(async () => ({ tone: "good" as const, text: "" }));
    const r = render(<OpenOrdersPanel rest={view("waiting", { cancel, cancelOnChain: chain })} asset="NEET" connected />);
    fireEvent.click(screen.getAllByTestId("rest-cancel")[1]); expect(cancel).toHaveBeenCalledWith("a/2");
    r.rerender(<OpenOrdersPanel rest={view("waiting", { busy: "cancel:a/2", cancel })} asset="NEET" connected />);
    const b = screen.getAllByTestId("rest-cancel"); expect(b.every((x) => (x as HTMLButtonElement).disabled)).toBe(true);
    r.rerender(<OpenOrdersPanel rest={view("waiting", { notes: { "a/1": "Cancelled on 1 of 3 servers. Not final yet: try again, or cancel with your wallet." }, cancel, cancelOnChain: chain })} asset="NEET" connected />);
    const row = screen.getAllByTestId("rest-row")[0]; expect(within(row).getByTestId("rest-cancel").textContent).toBe("Cancel again"); fireEvent.click(within(row).getByTestId("rest-cancel-chain")); expect(chain).toHaveBeenCalledWith("a/1");
  });
  it("servers away: the orders stay, marked 'will not fire', with the words and the wallet's way out", () => {
    const cancelAll = vi.fn(async () => ({ tone: "good" as const, text: "Cancelled on the chain. Final." }));
    render(<OpenOrdersPanel rest={view("away", { cancelAllWallet: cancelAll })} asset="NEET" connected />);
    expect(screen.getByTestId("rest-away").textContent).toMatch(/will not fire/); expect(screen.getByTestId("rest-away").textContent).toContain(REST_AWAY); expect(screen.getAllByTestId("rest-row")).toHaveLength(3);
    fireEvent.click(btn("rest-cancel-all")); expect(cancelAll).toHaveBeenCalled();
  });
  it("10 orders; empty; no key on this device; not connected", async () => {
    const t = render(<OpenOrdersPanel rest={view("ten")} asset="NEET" connected />); expect(screen.getAllByTestId("rest-row")).toHaveLength(10); t.unmount();
    const e = render(<OpenOrdersPanel rest={view("empty")} asset="NEET" connected />); expect(screen.getByTestId("rest-empty").textContent).toMatch(/TP\/SL/); e.unmount();
    const signToSee = vi.fn(async () => ({ tone: "good" as const, text: "Here are your orders. To see them change, sign again." })), s = render(<OpenOrdersPanel rest={view("sign", { signToSee })} asset="NEET" connected />);
    expect(btn("rest-sign-button").textContent).toBe("Sign once with your wallet to see your orders on this device"); await act(async () => { fireEvent.click(btn("rest-sign-button")); }); expect(signToSee).toHaveBeenCalled(); expect(screen.getByTestId("rest-said").textContent).toMatch(/Here are your orders/); s.unmount();
    render(<OpenOrdersPanel rest={view("waiting")} asset="NEET" connected={false} />); expect(screen.queryByTestId("rest-row")).toBeNull();
  });
  it("the number on the Orders tab: waiting and busy orders count, ended and filled do not", () => {
    const n = (s: string) => fixtureView(s).count; expect([n("waiting"), n("reached"), n("filled"), n("cancelled"), n("ended"), n("ten"), n("empty")]).toEqual([3, 2, 0, 1, 0, 10, 0]);
    expect(Object.keys(STATES)).toContain("away"); expect(fixtureView("waiting").lines.map((l) => l.label)).toEqual(["SL 27.00", "TP 36.00", "LIM 28.50"]);
  });
});

describe("TP/SL dialog", () => {
  const pos: TpSlPosition = { holding: "long", size: 10n * U, entry: 30n * U };
  const open = (rest = view("empty"), p = pos) => render(<TpSlDialog rest={rest} position={p} asset="NEET" onClose={() => {}} />);
  it("fields: both prices, the % from entry and from the price now, the worst price with its room (5 % stop, 1 % take profit), sizes All / 75 / 50 / 25, 'any price'", () => {
    open(); expect(screen.getByRole("dialog")).toBeTruthy(); expect((screen.getByTestId("tpsl-stop-room") as HTMLInputElement).value).toBe("5"); expect((screen.getByTestId("tpsl-take-room") as HTMLInputElement).value).toBe("1");
    expect(screen.getByTestId("tpsl-share").textContent).toBe("All75 %50 %25 %"); expect(btn("tpsl-set").disabled).toBe(true);
    type("tpsl-stop-input", "27"); expect(screen.getByTestId("tpsl-stop-away").textContent).toBe("10.0 % below your entry · 8.5 % below the price now"); expect(screen.getByTestId("tpsl-stop-worst").textContent).toBe("You get at least $25.65");
    type("tpsl-take-input", "36"); expect(screen.getByTestId("tpsl-take-away").textContent).toBe("20.0 % above your entry · 22.0 % above the price now"); expect(screen.getByTestId("tpsl-take-worst").textContent).toBe("You get at least $35.64");
    type("tpsl-stop-room", "10"); expect(screen.getByTestId("tpsl-stop-worst").textContent).toBe("You get at least $24.30");
    fireEvent.click(screen.getByTestId("tpsl-any")); expect(screen.getByTestId("tpsl-stop-worst").textContent).toBe("You get at least any price"); expect((screen.getByTestId("tpsl-stop-room") as HTMLInputElement).disabled).toBe(true);
    expect(btn("tpsl-set").disabled).toBe(false);
  });
  it("live validation with the sentences; a stop for a long above the price blocks Set; the stop warning is always shown", () => {
    open(); expect(screen.getByTestId("rest-stop-note").textContent).toMatch(/^A stop is not a guarantee\./);
    type("tpsl-stop-input", "31"); expect(screen.getByTestId("tpsl-stop-error").textContent).toBe("A stop loss for a long position must be below the price now."); expect(btn("tpsl-set").disabled).toBe(true);
    type("tpsl-stop-input", "27"); expect(screen.queryByTestId("tpsl-stop-error")).toBeNull(); type("tpsl-take-input", "20"); expect(screen.getByTestId("tpsl-take-error").textContent).toBe("A take profit for a long position must be above the price now."); expect(btn("tpsl-set").disabled).toBe(true);
    type("tpsl-take-input", "abc"); expect(screen.getByTestId("tpsl-take-error").textContent).toBe("Type a price like 27.50."); type("tpsl-take-room", "70"); type("tpsl-take-input", "36"); expect(screen.getByTestId("tpsl-take-error").textContent).toMatch(/between 0 and 50 %/);
  });
  it("a short: the stop must be above the price", () => {
    open(view("empty"), { holding: "short", size: 10n * U, entry: 30n * U }); type("tpsl-stop-input", "27"); expect(screen.getByTestId("tpsl-stop-error").textContent).toBe("A stop loss for a short position must be above the price now."); type("tpsl-stop-input", "33"); expect(screen.getByTestId("tpsl-stop-worst").textContent).toBe("You pay at most $34.65");
  });
  it("Set sends both orders (all of it, or a share), and shows what each server count came to", async () => {
    const place = vi.fn(async (w: Wish) => ({ tone: "good" as const, text: "Set. Held by 3 of 3 servers." })); open(view("empty", { place }));
    type("tpsl-stop-input", "27"); type("tpsl-take-input", "36"); fireEvent.click(screen.getByTestId("tpsl-share-25")); await act(async () => { fireEvent.click(btn("tpsl-set")); });
    expect(place).toHaveBeenCalledTimes(2); expect(place.mock.calls[0][0]).toMatchObject({ kind: "stop", holding: "long", qty: 2_500_000n, trigger: 27n * U, slippageBps: 500n }); expect(place.mock.calls[1][0]).toMatchObject({ kind: "take", qty: 2_500_000n, trigger: 36n * U, slippageBps: 100n });
    expect(screen.getByTestId("tpsl-said").textContent).toBe("Stop loss: Set. Held by 3 of 3 servers.Take profit: Set. Held by 3 of 3 servers."); expect(btn("tpsl-close").textContent).toBe("Done");
  });
  it("all of it = 'all'; 'any price' goes to the stop only; one held by 1 of 3 shows its warning", async () => {
    const place = vi.fn(async (w: Wish) => (w.kind === "stop" ? { tone: "warn" as const, text: "Held by 1 of 3: it needs 2 to fire, the servers are passing it on." } : { tone: "good" as const, text: "Set. Held by 3 of 3 servers." })); open(view("empty", { place }));
    type("tpsl-stop-input", "27"); type("tpsl-take-input", "36"); fireEvent.click(screen.getByTestId("tpsl-any")); await act(async () => { fireEvent.click(btn("tpsl-set")); });
    expect(place.mock.calls[0][0]).toMatchObject({ qty: "all", any: true }); expect(place.mock.calls[1][0].any).toBeUndefined(); expect(screen.getByTestId("tpsl-said").textContent).toMatch(/^Stop loss: Held by 1 of 3: it needs 2 to fire/);
  });
  it("servers away: it says so and Set stays off", () => { open(view("away")); type("tpsl-stop-input", "27"); expect(screen.getByTestId("tpsl-cannot").textContent).toMatch(/servers are away/); expect(btn("tpsl-set").disabled).toBe(true); });
  it("'How this works' has the honest texts", () => { open(); const t = screen.getByTestId("rest-how").textContent!; expect(t).toMatch(/only ever closes/); expect(t).toMatch(/two servers see the price/); expect(t).toMatch(/at most 7 days/); expect(t).toContain(REST_AWAY); });
});

describe("Limit section", () => {
  it("price and size give a limit order: buy at 28.50, 100 dollars; the worst price is the limit; not reached; fires at once when it is", () => {
    const place = vi.fn(async (_: Wish) => ({ tone: "good" as const, text: "Set. Held by 3 of 3 servers." })), r = view("empty", { place }); render(<LimitSection rest={r} buys asset="NEET" />);
    expect(btn("limit-submit").disabled).toBe(true); type("limit-price", "28.5"); type("limit-size", "100"); expect(screen.getByTestId("limit-worst").textContent).toMatch(/You pay at most \$28\.50/); expect(screen.queryByTestId("limit-reached")).toBeNull(); expect(screen.getByTestId("limit-away").textContent).toBe("3.4 % below the price now");
    expect(btn("limit-submit").textContent).toBe("Set limit buy 3.5088 NEET at $28.50"); fireEvent.click(btn("limit-submit")); expect(place).toHaveBeenCalledWith({ kind: "limit", buys: true, qty: (100n * U * U) / (28_500_000n), limit: 28_500_000n });
    type("limit-price", "31"); expect(screen.getByTestId("limit-reached").textContent).toMatch(/fires right away/);
  });
  it("a sell limit, in units; refusals shown; servers away turns it off", async () => {
    const r = render(<LimitSection rest={view("empty")} buys={false} asset="NEET" />); fireEvent.click(screen.getByTestId("limit-unit")); type("limit-price", "32"); type("limit-size", "2"); expect(btn("limit-submit").textContent).toBe("Set limit sell 2 NEET at $32.00"); expect(screen.getByTestId("limit-worst").textContent).toMatch(/You get at least \$32\.00/);
    type("limit-size", "0.1"); expect(screen.getByTestId("limit-error").textContent).toMatch(/The smallest order here is \$5/); r.unmount();
    render(<LimitSection rest={view("away")} buys asset="NEET" />); type("limit-price", "28"); type("limit-size", "100"); expect(btn("limit-submit").disabled).toBe(true); expect(screen.getByTestId("rest-away")).toBeTruthy();
  });
});

// ---- the order box with them
const at = Keypair.generate().publicKey, P = fixtureLimits.market.markPrice;
const item = () => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: at, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } }) as unknown as MarketItem;
const deskOf = (trade: SeatDesk["trade"]) => ({ view: { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } }, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade }) as unknown as SeatDesk;
describe("the order box", () => {
  beforeEach(() => { acc.wallet = Keypair.generate().publicKey; });
  it("without the resting desk it is the box it was: no switch, no fold", () => { render(<SeatTicket it={item()} d={deskOf(async () => true)} buys setBuys={() => {}} />); expect(screen.queryByTestId("seat-mode")).toBeNull(); expect(screen.queryByTestId("attach-fold")).toBeNull(); });
  it("with it: a Market / Limit switch; Limit shows the limit form in place of the market form", () => {
    render(<SeatTicket it={item()} d={deskOf(async () => true)} buys setBuys={() => {}} rest={view("empty")} />); expect(screen.getByTestId("seat-size-input")).toBeTruthy(); expect(screen.queryByTestId("limit-section")).toBeNull();
    fireEvent.click(screen.getByTestId("seat-mode-limit")); expect(screen.getByTestId("limit-section")).toBeTruthy(); expect(screen.queryByTestId("seat-size-input")).toBeNull(); expect(screen.getByTestId("seat-mode-limit").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("seat-mode-market")); expect(screen.getByTestId("seat-size-input")).toBeTruthy();
  });
  it("a market order with a stop and a take profit: set after the fill is confirmed, not before; refused prices block nothing but are said; a failed fill sets nothing", async () => {
    let done!: (ok: boolean) => void; const trade = vi.fn(() => new Promise<boolean>((r) => { done = r; })), placeAttached = vi.fn(async () => [{ tone: "good" as const, text: "Stop loss: Set. Held by 3 of 3 servers." }]);
    render(<SeatTicket it={item()} d={deskOf(trade as unknown as SeatDesk["trade"])} buys setBuys={() => {}} rest={view("empty", { placeAttached }, P)} />);
    const fold = screen.getByTestId("attach-fold"); expect(fold.textContent).toMatch(/Take profit \/ Stop loss/); expect(screen.getByTestId("attach-stop-note").textContent).toMatch(/^A stop is not a guarantee\./);
    const mark = Number(P) / 1e6; type("attach-stop", String(Math.round(mark * 0.9))); type("attach-take", String(Math.round(mark * 1.2))); type("seat-size-input", "50"); fireEvent.click(btn("seat-submit"));
    expect(trade).toHaveBeenCalled(); expect(placeAttached).not.toHaveBeenCalled(); await act(async () => { done(true); });
    expect(placeAttached).toHaveBeenCalledWith({ holding: "long", stop: BigInt(Math.round(mark * 0.9)) * U, take: BigInt(Math.round(mark * 1.2)) * U }); expect(screen.getByTestId("attach-said").textContent).toMatch(/Stop loss: Set\./);
  });
  it("a stop on the wrong side of the price is said in the fold, and nothing is set when the fill fails", async () => {
    let done!: (ok: boolean) => void; const trade = vi.fn(() => new Promise<boolean>((r) => { done = r; })), placeAttached = vi.fn(async () => []);
    render(<SeatTicket it={item()} d={deskOf(trade as unknown as SeatDesk["trade"])} buys setBuys={() => {}} rest={view("empty", { placeAttached }, P)} />);
    type("attach-stop", String(Math.round(Number(P) / 1e6) + 5)); expect(screen.getByTestId("attach-stop-error").textContent).toBe("A stop loss for a long position must be below the price now.");
    type("attach-stop", String(Math.round(Number(P) / 1e6) - 5)); type("seat-size-input", "50"); fireEvent.click(btn("seat-submit")); await act(async () => { done(false); }); expect(placeAttached).not.toHaveBeenCalled();
  });
});
