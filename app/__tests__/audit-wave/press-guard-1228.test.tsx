// @vitest-environment happy-dom
/**
 * A press orders what the button said when the finger went down, or nothing. Under a finger the page can change: a position is cut elsewhere, room comes back, a sheet opens. The rows are those of the
 * order box in work (ux2/order, 436b4e09c), as far as this box has the same parts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null, claims: 0 }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: true, busy: false, msg: null, claim: async () => { acc.claims++; } }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { SeatClose, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { CALM_MS, sameAim } from "@/components/lean/addons/seat-ticket/aim";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limits, limits: { spreadBps: 100n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const held = (side: "long" | "short", size: bigint) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at, seq: 1n }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [{ side, size, notional: (size * P) / U, pnl: 0n }] } });
let sent: { qty: bigint; buys: boolean }[];
const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: async (w: { qty: bigint; buys: boolean }) => { sent.push(w); return true; }, close: async () => true, ...o }) as unknown as SeatDesk;
const tight = item({ coreState: { maxOi: 800_000n, oiLong: 0n, oiShort: 0n } }); // a side with room for $80
const Page = ({ d, it: it0 = item() }: { d: SeatDesk; it?: MarketItem }) => { const [buys, setBuys] = useState(true); return <SeatTicket it={it0} d={d} buys={buys} setBuys={setBuys} />; };
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement & HTMLButtonElement, text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
const type = (v: string, id = "seat-money") => fireEvent.change(el(id), { target: { value: v } }), side = (id: string) => el(id).getAttribute("aria-checked");
let clock = 1_800_000_000_000;
beforeEach(() => {
  sent = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; acc.claims = 0; clock += 1_000_000; /* like the page's own it never goes back: the last tap is remembered */ vi.spyOn(performance, "now").mockImplementation(() => clock);
  // nothing has a place on the page here: the box is there
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
});
afterEach(() => { cleanup(); __forgetTypedForTest(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("a press orders what the button said when the finger went down, or nothing", () => {
  const wait = () => { clock += CALM_MS; }, long = (size: bigint) => desk({ view: held("long", size), mayTrade: true });
  const reduce = (usd: string) => { fireEvent.click(el("seat-side-short")); type(usd, "seat-size-input"); wait(); };
  it("a position that is cut elsewhere: 'Close $50' never sends the order that turns it, however long the finger stays down", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); expect(text("seat-submit")).toBe("Close $50.00 of your long");
    fireEvent.pointerDown(el("seat-submit")); r.rerender(<Page d={long((U * 4n) / 10n)} />); expect(text("seat-submit")).toMatch(/^Close and short NEET · \$10/);
    clock += 60_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); expect(text("seat-held")).toMatch(/nothing was sent/);
    fireEvent.pointerDown(el("seat-submit")); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); expect(text("seat-held")).toBeNull();
  });
  it("turning round: the part that opens is measured by itself, not only the sum", () => {
    const r = render(<Page d={long(50n * U)} />); reduce("5050"); expect(text("seat-submit")).toMatch(/^Close and short NEET · \$5\d\.\d\d$|^Close and short NEET · \$4\d\.\d\d$/);
    fireEvent.pointerDown(el("seat-submit")); r.rerender(<Page d={long(50n * U - (U * 9n) / 10n)} />); expect(text("seat-submit")).toMatch(/^Close and short NEET · \$1[34]\d/); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("turning round into a larger turn: a pause after it too, and the price alone does not hold it back", () => {
    const r = render(<Page d={long(U)} />); reduce("150"); expect(text("seat-submit")).toMatch(/^Close and short NEET · \$(50|49\.\d\d)/); r.rerender(<Page d={long((U * 6n) / 10n)} />); fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
    wait(); fireEvent.pointerDown(el("seat-submit")); const p = (P * 1005n) / 1000n, d = long((U * 6n) / 10n); r.rerender(<Page d={{ ...d, lane: { ...d.lane, prices: [p, p, p] } } as SeatDesk} it={item({ markPrice: p })} />); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  it("a finger that goes down while the button is off, or in the pause, orders nothing when it comes up later", () => {
    const r = render(<Page d={desk({ busy: "close" })} />); type("100"); fireEvent.pointerDown(el("seat-submit")); r.rerender(<Page d={desk()} />); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); cleanup(); __forgetTypedForTest();
    const q = render(<Page d={long(U)} />); reduce("50"); q.rerender(<Page d={long((U * 4n) / 10n)} />); clock += 100; fireEvent.pointerDown(el("seat-submit")); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("the second tap of a double tap on what opened the sheet orders and closes nothing; a tap of its own does", () => {
    const closed: number[] = [], tap = (x: Element, o: object = { clientX: 100, clientY: 700 }) => { fireEvent.pointerDown(x, o); fireEvent.click(x, o); };
    render(<><button data-testid="bar">Long</button><Page d={desk()} /></>); type("100"); wait(); tap(el("bar")); clock += 200; tap(el("seat-submit"), { clientX: 110, clientY: 705 }); expect(sent).toEqual([]); clock += 1_000; tap(el("seat-submit")); expect(sent).toHaveLength(1); cleanup();
    render(<><button data-testid="bar">Close</button><SeatClose it={item()} d={desk({ view: held("long", U), mayTrade: true, close: async (_: bigint, s: number) => { closed.push(s); return true; } })} /></>); clock += 1_000; tap(el("bar")); clock += 200; tap(el("seat-close")); expect(closed).toEqual([]);
    clock += 1_000; tap(el("bar")); clock += 200; tap(el("seat-close"), { clientX: 100, clientY: 300 }); expect(closed, "somewhere else on the page is a press of its own").toEqual([100]);
  });
  it("the portfolio: the first tap comes before anything of the close is on the page", () => {
    const closed: number[] = [], tap = (x: Element, y = 700) => { fireEvent.pointerDown(x, { clientX: 100, clientY: y }); fireEvent.click(x, { clientX: 100, clientY: y }); }, sheet = <SeatClose it={item()} d={desk({ view: held("long", U), mayTrade: true, close: async (_: bigint, s: number) => { closed.push(s); return true; } })} />;
    clock += 5_000; const r = render(<button data-testid="row">Close</button>); tap(el("row")); r.rerender(<><button data-testid="row">Close</button>{sheet}</>); clock += 150; tap(el("seat-close"), 710); expect(closed).toEqual([]);
    clock += 1_000; tap(el("seat-close-50")); clock += 150; tap(el("seat-close"), 740); expect(closed, "a share, and at once its button").toEqual([50]);
  });
  it("three quick taps are no more meant than two", () => {
    const closed: number[] = [], tap = (x: Element, y = 700) => { fireEvent.pointerDown(x, { clientX: 100, clientY: y }); fireEvent.click(x, { clientX: 100, clientY: y }); };
    render(<><button data-testid="row">Close</button><SeatClose it={item()} d={desk({ view: held("long", U), mayTrade: true, close: async (_: bigint, s: number) => { closed.push(s); return true; } })} /></>); clock += 5_000;
    tap(el("row")); for (let i = 0; i < 3; i++) { clock += 200; tap(el("seat-close")); } expect(closed).toEqual([]); clock += 400; tap(el("seat-close")); expect(closed).toEqual([100]);
  });
  it("'Close near X': the price it names may not move away under the finger, nor does a second tap agree to it", () => {
    const closed: bigint[] = [], at_ = (f: bigint) => { const far = (P * f) / 100n; return <SeatClose it={item()} d={desk({ view: held("short", U), mayTrade: true, lane: { ...desk().lane, prices: [far, far, far] }, far: { share: 100 }, close: async (_: bigint, __: number, b: bigint) => { closed.push(b); return true; } })} />; };
    clock += 5_000; const r = render(at_(120n)), yes = () => el("seat-far-yes"), down = (x: Element) => fireEvent.pointerDown(x, { clientX: 50, clientY: 50 });
    down(yes()); r.rerender(at_(130n)); clock += 1_000; fireEvent.click(yes()); expect(closed).toEqual([]); down(yes()); r.rerender(at_(131n)); fireEvent.click(yes()); expect(closed).toEqual([(P * 131n) / 100n]);
    clock += 5_000; down(el("seat-close")); clock += 200; down(yes()); fireEvent.click(yes()); expect(closed).toHaveLength(1);
  });
  it("a close whose button was off when the finger went down closes nothing", () => {
    const closed: number[] = [], d = (busy: string | null) => desk({ view: held("long", U), mayTrade: true, busy, close: async (_: bigint, s: number) => { closed.push(s); return true; } }), r = render(<SeatClose it={item()} d={d("deposit")} />);
    clock += 5_000; fireEvent.pointerDown(el("seat-close")); r.rerender(<SeatClose it={item()} d={d(null)} />); clock += 1_000; fireEvent.click(el("seat-close")); expect(closed).toEqual([]); fireEvent.pointerDown(el("seat-close")); fireEvent.click(el("seat-close")); expect(closed).toEqual([100]);
  });
  it("what counts as the same turn: the very same position closed, and what opens within a quarter", () => {
    const a = { kind: "turn", at: "m", buys: false, q: 5_050n, turns: 5_000n, opens: 50n, pays: 0n } as const;
    expect(sameAim(a, { ...a, q: 5_060n, opens: 60n })).toBe(true); expect(sameAim(a, { ...a, q: 5_090n, opens: 90n })).toBe(false); expect(sameAim(a, { ...a, turns: 4_995n, opens: 55n })).toBe(false); expect(sameAim(a, { ...a, q: 5_200n })).toBe(false);
  });
  it("another wallet under the finger: nothing goes out of it", () => {
    const r = render(<Page d={desk()} />); type("100"); wait(); fireEvent.pointerDown(el("seat-submit")); acc.wallet = k(); r.rerender(<Page d={desk()} />); type("100"); fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("a keyboard, a switch or a screen reader presses without a pointer: that orders", () => { render(<Page d={desk()} />); type("100"); el("seat-submit").click(); expect(sent).toHaveLength(1); });
  it("'Close all' while the position is cut to half elsewhere closes what is left", () => {
    const shares: number[] = [], d = (size: bigint) => desk({ view: held("long", size), mayTrade: true, close: async (_: bigint, s: number) => { shares.push(s); return true; } }), r = render(<SeatClose it={item()} d={d(U)} />);
    fireEvent.pointerDown(el("seat-close")); r.rerender(<SeatClose it={item()} d={d(U / 2n)} />); expect(text("seat-close")).toBe("Close all"); expect(text("seat-close-size")).toContain("$50.00"); fireEvent.click(el("seat-close")); expect(shares).toEqual([100]);
  });
  it("the same without a finger that is seen: a pause after the change", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); r.rerender(<Page d={long((U * 4n) / 10n)} />);
    fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); wait(); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  it("the room of a side comes back: the order under the finger does not grow with it", () => {
    const small = item({ coreState: { maxOi: 6_000_000n, oiLong: 0n, oiShort: 0n } }), large = item({ coreState: { maxOi: 60_000_000n, oiLong: 0n, oiShort: 0n } }), r = render(<Page d={desk()} it={large} />); type("500"); fireEvent.change(screen.getByTestId("seat-lever"), { target: { value: "4" } }); expect(text("seat-submit")).toMatch(/\$1,9\d\d/); r.rerender(<Page d={desk()} it={small} />); expect(text("seat-submit")).toMatch(/\$59\d|\$600/);
    const was = text("seat-submit")!; wait(); fireEvent.pointerDown(el("seat-submit")); r.rerender(<Page d={desk()} it={large} />); expect(text("seat-submit")).not.toBe(was);
    clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("the price moves a little under the finger: that is the same order", () => {
    const r = render(<Page d={desk()} />); type("100"); wait(); fireEvent.pointerDown(el("seat-submit")); const p = (P * 1005n) / 1000n;
    r.rerender(<Page d={desk({ lane: { ...desk().lane, prices: [p, p, p] } })} it={item({ markPrice: p })} />); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  it("Space is held on it: the same question", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); fireEvent.keyDown(el("seat-submit"), { key: " " }); r.rerender(<Page d={long((U * 4n) / 10n)} />); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("closing: a part that has become too small is not turned into all of it", () => {
    const shares: number[] = [], d = (size: bigint, minUsd = 5n * U) => desk({ view: held("long", size), mayTrade: true, lane: { ...desk().lane, minUsd }, close: async (_: bigint, s: number) => { shares.push(s); return true; } });
    const r = render(<SeatClose it={item()} d={d(U)} />); fireEvent.click(el("seat-close-50")); r.rerender(<SeatClose it={item()} d={d(U / 100n)} />);
    expect(text("seat-close")).toBe("That part is too small now"); fireEvent.click(el("seat-close")); expect(shares).toEqual([]);
    fireEvent.click(el("seat-close-100")); expect(text("seat-close")).toBe("Close all"); expect(text("seat-close-size")).toContain("$1.00"); fireEvent.click(el("seat-close")); expect(shares).toEqual([100]);
  });
  it("the servers go away under the finger: the wallet's close is another button, not the same one with other words", () => {
    const d = (away: boolean) => desk({ view: held("long", U), mayTrade: true, lane: { ...desk().lane, ...(away ? { alive: 0, away: true, prices: [] } : {}) } }), r = render(<SeatClose it={item()} d={d(false)} />), was = el("seat-close");
    r.rerender(<SeatClose it={item()} d={d(true)} />); expect(el("seat-ask-close")).not.toBe(was); expect(was.isConnected).toBe(false);
  });
  it("the same amount typed again after an order is a new order: other money behind it does not hold it back", () => {
    const r = render(<Page d={desk({ mayTrade: true })} />); type("50"); wait(); type(""); const p = (P * 11n) / 10n;
    r.rerender(<Page d={desk({ mayTrade: true, lane: { ...desk().lane, prices: [p, p, p] } })} it={item({ markPrice: p })} />); type("50"); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); expect(text("seat-held")).toBeNull();
  });
  it("off and on again with nothing typed is no new order: a pause where it became another one", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); r.rerender(<Page d={{ ...long((U * 4n) / 10n), busy: "deposit" } as SeatDesk} />); r.rerender(<Page d={long((U * 4n) / 10n)} />);
    fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); wait(); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  // the size of an opening is counted from the money, the room and the price: it is nothing that the person typed
  const small = item({ coreState: { maxOi: 6_000_000n, oiLong: 0n, oiShort: 0n } }), large = item({ coreState: { maxOi: 60_000_000n, oiLong: 0n, oiShort: 0n } });
  const press = () => { fireEvent.pointerDown(el("seat-submit"), { clientX: 200, clientY: 500 }); fireEvent.click(el("seat-submit"), { clientX: 200, clientY: 500 }); };
  const four = () => fireEvent.change(el("seat-lever"), { target: { value: "4" } }), usd = () => Number((sent[0]!.qty * P) / U) / 1e6;
  it("room that comes back just before the tap: a pause first, and then the order that the button says", () => {
    const r = render(<Page d={desk()} it={large} />); type("500"); four(); r.rerender(<Page d={desk()} it={small} />); expect(text("seat-submit")).toMatch(/\$59\d|\$600/); wait();
    r.rerender(<Page d={desk()} it={large} />); expect(text("seat-submit")).toMatch(/\$1,9\d\d/); clock += 50; press(); expect(sent).toEqual([]); expect(text("seat-held")).toMatch(/nothing was sent/);
    wait(); press(); expect(sent).toHaveLength(1); expect(usd()).toBeGreaterThan(1_900);
  });
  it("room that goes away just before the tap, and room that comes back while the button is off: the same pause", () => {
    const r = render(<Page d={desk()} it={large} />); type("500"); four(); wait(); r.rerender(<Page d={desk()} it={small} />); clock += 50; press(); expect(sent).toEqual([]); wait();
    r.rerender(<Page d={desk({ busy: "deposit" })} it={small} />); r.rerender(<Page d={desk({ busy: "deposit" })} it={large} />); clock += 5_000; r.rerender(<Page d={desk()} it={large} />); clock += 50; press(); expect(sent).toEqual([]);
    wait(); press(); expect(sent).toHaveLength(1);
  });
  const gone = (o: object = {}) => { const h = held("long", U); return desk({ view: { ...h, account: { ...h.account, positions: [] } }, mayTrade: true, ...o }); };
  it.each([["at once", false], ["while the button was off", true]])("a position closed elsewhere just before the tap (%s): the close opens no short of the money that was typed before", (_, off) => {
    const r = render(<Page d={long(U)} />); type("100"); reduce("50"); expect(text("seat-submit")).toBe("Close $50.00 of your long");
    if (off) { r.rerender(<Page d={{ ...long(U), busy: "deposit" } as SeatDesk} />); r.rerender(<Page d={gone({ busy: "deposit" })} />); }
    // the money that was typed before was for the other side: the box is empty then, so not even a later press opens anything until an amount is typed again
    r.rerender(<Page d={gone()} />); expect(text("seat-submit")).toBe("Enter an amount"); clock += 50; press(); expect(sent).toEqual([]); wait(); press(); expect(sent).toEqual([]);
    type("100"); press(); expect(sent).toHaveLength(1);
  });
  it("a position that opens elsewhere just before the tap: an opening does not become a close or a turn", () => {
    const r = render(<Page d={gone()} />); fireEvent.click(el("seat-side-short")); type("100"); wait(); expect(text("seat-submit")).toMatch(/^Short/);
    r.rerender(<Page d={long(U)} />); clock += 50; if (!el("seat-submit").disabled) press(); expect(sent).toEqual([]);
  });
  it.each([["up", 110n], ["down", 90n]])("the price jumps %s just before the tap: a pause, and then the order at the new price", (_, to) => {
    const r = render(<Page d={desk()} />); type("100"); wait(); const p = (P * to) / 100n; r.rerender(<Page d={desk({ lane: { ...desk().lane, prices: [p, p, p] } })} it={item({ markPrice: p })} />);
    clock += 50; press(); expect(sent).toEqual([]); wait(); press(); expect(sent).toHaveLength(1);
  });
  it.each<[string, SeatDesk, () => void]>([
    ["the amount", desk(), () => type("300")], ["the leverage", desk(), four], ["the side", desk(), () => fireEvent.click(el("seat-side-short"))], ["a share of the money", desk(), () => fireEvent.click(el("seat-money-pct-25"))],
    ["a close", long(U), () => { fireEvent.click(el("seat-side-short")); type("50", "seat-size-input"); }], ["a turn", long(U), () => { fireEvent.click(el("seat-side-short")); type("150", "seat-size-input"); }],
  ])("what the person changes themselves makes no pause: %s", (_, d, change) => {
    render(<Page d={d} it={large} />); type("100"); wait(); const was = text("seat-submit"); change(); expect(text("seat-submit")).not.toBe(was); clock += 1; press(); expect(sent).toHaveLength(1); expect(text("seat-held")).toBeNull();
  });
});
