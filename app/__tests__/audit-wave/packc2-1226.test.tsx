// @vitest-environment happy-dom
/** Pack C 2 (rw-final-appc-1226-r2, FAIL 7.4): each finding with the reviewer's repro as a row. Its rows on the box "add your fees to the liquidity" (2, and two of 8) went with the box (one fee split, 26 Dec). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ wallet: {} as object, seatNow: null as ((v: unknown) => object) | null }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet, useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/seat/orders", async (o) => { const real = await o<typeof import("@/lib/engine/addons/seat/orders")>(); return { ...real, mayTrade: (...a: Parameters<typeof real.mayTrade>) => !!h.seatNow || real.mayTrade(...a), parseSeat: (...a: Parameters<typeof real.parseSeat>) => h.seatNow?.(a[3]) ?? real.parseSeat(...a) }; });
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { openQty } from "@/lib/engine/addons/seat/cost";
import { LIFE, Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { seatOrder, type TradeDeps } from "@/lib/engine/addons/seat/flow";
import { CALLED_OFF, FORCED, NOT_IN_TIME, NO_NEW_PRICE, PART_CLOSED, PART_CLOSED_BOTH, POOL_NOT_IN_TIME, POOL_PRICE_OLD, closeSaid, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { usePoolPrice } from "@/lib/live/page-price";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { vi.useFakeTimers(); __forgetTypedForTest(); window.localStorage.clear(); h.seatNow = null; h.wallet = { publicKey: me }; acc.wallet = me; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("1: the loss line says its condition", () => {
  it("$276 is the worst run with nobody pushing the price, in the same sentence", () => {
    render(<LaunchRisk />); expect(screen.getByTestId("launch-loss-tests").textContent).toContain("In our tests with nobody pushing the price, the worst run lost $276 of $1,000.");
  });
});

const F = fixtureLimits, P = F.market.markPrice, at = key();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = (equity = 100n * U, seat: object = {}, positions: object[] = []) => ({ address: at, slot: 1000n, seat: { asked: false, forced: false, askQty: 0n, askSlot: 0n, ownSlot: 0n, keys: [], portfolio: at, ...seat }, account: { equity, capital: equity, lockedMargin: 0n, positions } });
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: vi.fn(async () => true), close: async () => true, ...o }) as unknown as SeatDesk;
const ticket = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys setBuys={() => {}} />;
const type = (value: string) => fireEvent.change(screen.getByTestId("seat-money"), { target: { value } });

describe("4: the market's own close is told as it is", () => {
  const long = [{ side: "long", size: U, notional: P, pnl: 0n }];
  it.each([["the market's", { forced: true, askSlot: 100n }, POOL_NOT_IN_TIME], ["the owner's", { askQty: 1n, ownSlot: 100n }, NOT_IN_TIME]] as const)("%s close that ran out", (_n, seat, said) => {
    render(ticket(desk({ view: view(100n * U, { asked: true, ...seat }, long) }))); expect(screen.getByTestId("seat-ask-over").textContent).toContain(said);
  });
  it("a press on it is answered in the same words; the owner's close keeps its own", () => {
    const no = (t: string) => new Error(t);
    expect([whyNotFilled(no(NOT_IN_TIME), false, true), whyNotFilled(no(NO_NEW_PRICE), false, true)]).toEqual([POOL_NOT_IN_TIME, POOL_PRICE_OLD]);
    expect([whyNotFilled(no(NOT_IN_TIME)), whyNotFilled(no(NO_NEW_PRICE))]).toEqual([NOT_IN_TIME, NO_NEW_PRICE]);
    expect(POOL_NOT_IN_TIME + POOL_PRICE_OLD).not.toMatch(/No price was agreed|since you asked/);
  });
  it("a part that went beside the market's close does not blame the liquidity", () => {
    const now = { held: 6n, asked: true };
    expect(closeSaid(10n, now, false, true).text).toBe(PART_CLOSED_BOTH); expect(PART_CLOSED_BOTH).not.toContain("liquidity");
    expect(closeSaid(10n, now).text).toBe(PART_CLOSED); expect(closeSaid(10n, { held: 10n, asked: false }, true).text).toBe(CALLED_OFF);
  });
  it("the price it closes at is not called the price now", () => { expect(FORCED).not.toContain("price now"); expect(FORCED).toContain("about a minute old"); });
});

describe("5: the smallest buy is worth the smallest order at the servers' price too", () => {
  it.each([0n, 21n, 25n, 29n, 90n])("the market's price %s bps above the servers'", (bps) => {
    const low = (P * (10_000n - bps)) / 10_000n, d = desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [low, low, low], capUsd: 10_000n * U, minUsd: 5n * U } });
    render(ticket(d));
    // the size follows from the amount, the fees inside it: the smallest amount the box takes is found cent by cent
    const sizes: bigint[] = [];
    for (let cents = 500; cents <= 520; cents++) {
      type((cents / 100).toFixed(2));
      if ((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled) { expect(sizes, `${cents} is refused above an amount that was taken`).toHaveLength(0); continue; }
      fireEvent.click(screen.getByTestId("seat-submit")); sizes.push(vi.mocked(d.trade).mock.calls.at(-1)![0].qty);
      act(() => { vi.mocked(d.trade).mock.calls.at(-1)![2]!("failed"); });
    }
    expect(sizes.length).toBeGreaterThan(0);
    for (const q of sizes) expect((q * low) / U).toBeGreaterThanOrEqual(5n * U);
    expect((sizes[0]! * low) / U).toBeLessThan(5_020_000n);
  });
  it("no further than 1% under the order's own price, whatever one server says", () => {
    expect(openQty(5n * U, P, 5n * U, P / 2n)).toBe(openQty(5n * U, P, 5n * U, (P * 99n) / 100n));
    expect(openQty(50n * U, P, 5n * U, P / 2n)).toBe((50n * U * U) / P); // a larger order is what was typed
  });
});

describe("7: the deposit is only said to be in while it is", () => {
  it("the room stays, the words go: what stood above the button at the press keeps its height when the order is through; another market starts anew", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(328); const room = () => screen.getByTestId("seat-room-above");
    const r = render(ticket(desk({ view: null, mayTrade: false }))); type("50"); expect(room().style.minHeight).toBe(""); for (const id of ["seat-money", "seat-lever-block", "seat-pays"]) expect(room().contains(screen.getByTestId(id))).toBe(true); expect(room().contains(screen.getByTestId("seat-submit"))).toBe(false);
    fireEvent.click(screen.getByTestId("seat-submit")); r.rerender(ticket(desk())); expect(room().style.minHeight).toBe("328px"); r.rerender(ticket(desk({ view: view(0n) }))); expect(room().style.minHeight).toBe("328px");
    vi.restoreAllMocks();
  });
  it("the box of the money stays where it is, and nothing says that a deposit is in", () => {
    const r = render(ticket(desk({ view: null, mayTrade: false }))); type("50"); fireEvent.click(screen.getByTestId("seat-submit"));
    r.rerender(ticket(desk({ busy: "buy" }))); expect(screen.getByTestId("seat-money")).toBeTruthy(); expect(screen.queryByText(/deposit is in/i)).toBeNull();
    r.rerender(ticket(desk({ busy: "buy", view: view(0n) }))); expect(screen.getByTestId("seat-money")).toBeTruthy(); expect(screen.queryByText(/deposit is in/i)).toBeNull();
  });
});

describe("8: guards that a row now notices", () => {
  it("an answer that is too old as it arrives is never on the page, not even until the next timer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: { get: () => null }, json: async () => ({ px: 1.5, ageMs: 6_001 }) })));
    const r = renderHook(() => usePoolPrice("Mtooold")); await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); }); // no timer runs
    expect(r.result.current).toBeNull();
  });
});

describe("9: two tabs, a confirmed deposit in each", () => {
  it("neither tab says that a deposit is not confirmed", async () => {
    vi.useRealTimers();
    const tab = async () => { vi.resetModules(); return vi.importActual<typeof import("@/lib/engine/addons/views/enable")>("@/lib/engine/addons/views/enable"); };
    const m = key(), A = await tab(), B = await tab(); expect(A).not.toBe(B);
    const send = (E: typeof A, sig: string, gate: Promise<void>) => E.sendDeposit({ ctx: { conn: {}, dep: {}, lean: { isTransientError: () => false, explainError: () => "refused" } }, wallet: { publicKey: me, signTransaction: async (t: unknown) => t }, sleep: async () => {},
      sender: async ({ wallet }: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await wallet.signTransaction({}); await gate; return sig; } } as never, m, "x", async () => ({ label: "a", instructions: [], signers: [] }));
    let a!: () => void, b!: () => void; const ga = new Promise<void>((r) => { a = r; }), gb = new Promise<void>((r) => { b = r; });
    const pa = send(A, "a", ga), pb = send(B, "b", gb); await new Promise((r) => setTimeout(r, 20));
    a(); A.depositDone(m, await pa); expect([A.depositUnclear(m), B.depositUnclear(m)]).toEqual([true, true]);
    b(); B.depositDone(m, await pb); expect([A.depositUnclear(m), B.depositUnclear(m)]).toEqual([false, false]);
  });
});

describe("order life: 40 slots, and whatever waits for an order waits that long", () => {
  const pool = { cfg: key(), program: key() }, seat = { address: at, seat: { seq: 1n, asked: false, portfolio: at, keys: [] } as never };
  it("an order is signed for 40 slots, and the chain is read until it is past the last one (one slot a read)", async () => {
    let slot = 1000n, lasted = 0n;
    h.seatNow = () => ({ seq: 1n });
    const d = { pool, wallet: me, sleep: async () => {}, keys: { get: async () => ({ publicKey: key() }) }, ctx: { conn: { getAccountInfoAndContext: async () => ({ context: { slot: Number(slot++) }, value: {} }) } },
      lane: { slot: () => 1000n, send: async (_d: unknown, o: { madeSlot: bigint; lastSlot: bigint }) => { lasted = o.lastSlot - o.madeSlot; return { kind: "late" }; } } } as unknown as TradeDeps;
    const end = await seatOrder(d, { address: at, seat: { ...seat.seat, keys: [] } }, { buys: true, qty: U, worst: P });
    expect(lasted).toBe(40n); expect(LIFE).toBeLessThanOrEqual(50n); expect(end).toMatchObject({ kind: "refused", why: "late" });
  });
  it("an order with no answer at all is not given up while it can still fill, also with slots of 0.6 s", async () => {
    const socks: Socket[] = [], lane = new Lane(["a", "b", "c"], () => { const s: Socket = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }; socks.push(s); return s; });
    const shut = lane.open({ pool: key(), seat: at, portfolio: at }); socks.forEach((s) => s.onopen!());
    let ended = false; void lane.send({ pool: key(), seat: at, portfolio: at }, { seat: at, seq: 1n, qty: U, worst: P, buys: true, reduceOnly: false, madeSlot: 1n, lastSlot: 1n + LIFE }, { publicKey: key(), sign: async () => new Uint8Array(64) } as never).then(() => { ended = true; });
    await tick(Number(LIFE) * 600); expect(ended).toBe(false); shut();
  });
});
