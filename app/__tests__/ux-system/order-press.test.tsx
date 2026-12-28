// @vitest-environment happy-dom
/**
 * The presses of the order box: what the button offers and what it orders are never the same press, the keys end at the button and a held key orders nothing, and a fill is said only when it is one.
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
import { CALM_MS, DONE_MS, SeatClose, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { sameAim } from "@/components/lean/addons/seat-ticket/aim";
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

describe("too much for the room: the button offers what fits", () => {
  it("one press puts the amount in and orders nothing; the second tap of a double tap orders nothing either; the next press orders it", () => {
    render(<Page d={desk()} it={tight} />); type("500"); const said = /^Room for \$(\d+\.\d\d): put in \$(\d+\.\d\d)$/.exec(text("seat-use-less")!)!;
    expect(Number(said[1])).toBeLessThanOrEqual(80); expect(screen.queryByTestId("seat-submit")).toBeNull();
    // the offer does not look like an order: no colour of a side until the amount is one that can go
    const look = () => el(screen.queryByTestId("seat-use-less") ? "seat-use-less" : "seat-submit").className; expect(look()).not.toMatch(/bg-(long|short|act)\b/);
    fireEvent.click(el("seat-use-less")); expect([sent, el("seat-money").value, screen.queryByTestId("seat-use-less")]).toEqual([[], said[2], null]); expect(look()).toMatch(/bg-long\b/);
    clock += CALM_MS - 1; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
    clock += 1; fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); expect((sent[0]!.qty * P) / U).toBeLessThanOrEqual(80n * U);
  });
  it("the room grows, or the free money comes, while a finger is down on that button: the press orders nothing", () => {
    const grown = item(), r = render(<Page d={desk({ mayTrade: true })} it={tight} />); type("500"); fireEvent.pointerDown(el("seat-use-less")); r.rerender(<Page d={desk({ mayTrade: true })} it={grown} />);
    expect(text("seat-submit")).toMatch(/^Long NEET · \$49\d/); fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); clock += CALM_MS; fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); cleanup(); __forgetTypedForTest(); sent = [];
    acc.tokenBalance = 0n; const f = render(<Page d={desk()} />); type("100"); const was = el("seat-faucet"); acc.tokenBalance = 2_500n * U; f.rerender(<Page d={desk()} />); expect(el("seat-submit")).not.toBe(was); fireEvent.click(was); fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
    clock += CALM_MS; fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  it("who corrects the amount with the keys can order at once", () => { render(<Page d={desk()} it={tight} />); type("500"); type("50"); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); });
  it("beside the offer every figure is that of what fits, or none", () => {
    render(<Page d={desk()} it={tight} />); type("500"); const ids = ["seat-size", "seat-cost", "seat-expected", "seat-liq", "seat-margin", "seat-cost-parts"], was = ids.map(text), room = /^Room for (\$[\d.]+):/.exec(text("seat-use-less")!)![1]!; expect(text("seat-size")).toContain(room); expect(text("seat-worst")).toBe("–");
    fireEvent.click(el("seat-use-less")); const now = ids.map(text); expect(now[0]).toContain(room); /* the same figures before and after the press; the money put in is only then what leaves the wallet */ expect(now.slice(0, 5)).toEqual(was.slice(0, 5)); expect(now[5]).toContain(was[5]!.split("Leaves")[0]!); cleanup(); __forgetTypedForTest();
    render(<Page d={desk()} it={tight} />); type("500"); expect(text("seat-pays")).toBe("–"); const behind = Number(text("seat-margin")!.replace(/[^\d.]/g, "")); expect(behind).toBeGreaterThan(70); expect(behind).toBeLessThan(81);
  });
  it("more typed than there is: no figure of the impossible order stays, with a position and without (review H1)", () => {
    const has = { ...held("long", 3n * U) }; (has.account.positions[0] as Record<string, unknown>).health = { status: "ok", liqPrice: 74n * U, liquidatable: false }; acc.tokenBalance = 100n * U;
    for (const view of [null, has]) {
      render(<Page d={desk({ view, mayTrade: true })} />); type("4000"); expect(text("seat-use-all")).toBe("You have $100.00: put it in");
      for (const id of ["seat-liq", "seat-size", "seat-cost", "seat-expected", "seat-worst", "seat-margin", "seat-pays"]) expect([id, text(id)]).toEqual([id, "–"]);
      expect(el("seat-liq").parentElement!.textContent).not.toMatch(/\d/); expect(screen.queryByTestId("seat-rent")).toBeNull();
      fireEvent.click(el("seat-use-all")); expect(text("seat-liq")).toMatch(/\d/); expect(text("seat-worst")).toMatch(/\d/); expect(text("seat-margin")).toMatch(/\d/); if (!view) expect(screen.queryByTestId("seat-rent")).toBeTruthy(); cleanup(); __forgetTypedForTest();
    }
  });
  it("the price on chain has not caught up: the box opens, so the vault does not say that there is no room (review H3)", () => {
    render(<Page d={desk({ mayTrade: true })} it={item({ priceCheck: "far", bySeat: true })} />); type("50"); expect(el("seat-submit").disabled).toBe(false); expect(text("seat-pool")).not.toMatch(/none now/); cleanup(); __forgetTypedForTest();
    // without the servers' prices nothing opens, and it says none
    render(<Page d={desk({ mayTrade: true, lane: { alive: 3, away: false, slot: 1000n, prices: [], capUsd: 10_000n * U, minUsd: 5n * U } })} it={item({ priceCheck: "far", bySeat: true })} />); type("50"); expect(el("seat-submit").disabled).toBe(true); expect(text("seat-pool")).toMatch(/none now/);
  });
  it("what the button says about a wrong amount is said aloud too, and the way out of a part that is too small is in sight", () => {
    render(<Page d={desk()} />); type("1,5"); expect(screen.getByRole("alert").textContent).toBe("Use a dot for decimals, like 1.5, and no commas."); type("9999"); expect(screen.getByRole("alert").textContent).toBe("You have $5,000.00 to use"); type("50"); expect(screen.queryByRole("alert")).toBeNull(); cleanup(); __forgetTypedForTest();
    render(<Page d={desk({ view: held("long", U), mayTrade: true })} />); fireEvent.click(el("seat-side-short")); type("0.5", "seat-size-input"); expect(text("seat-submit")).toBe("That part is too small"); expect(text("seat-stop")).toMatch(/All of it can always be closed/); expect(el("seat-stop").className).not.toMatch(/sr-only/);
  });
  it("a visitor whose seat nobody has read can type", () => { acc.wallet = null; render(<Page d={desk({ view: undefined })} />); type("100"); expect(text("seat-size")).toMatch(/^\$9\d/); });
  it("it is the same button at the same place, so that the finger that pressed it is on the order", () => {
    render(<Page d={desk()} it={tight} />); type("500"); const b = el("seat-use-less"); fireEvent.click(b); expect(el("seat-submit")).toBe(b);
  });
  it("nobody is offered more than the wallet holds", () => { acc.tokenBalance = 30n * U; render(<Page d={desk()} it={tight} />); type("500"); expect(screen.queryByTestId("seat-use-less")).toBeNull(); expect(text("seat-use-all")).toBe("You have $30.00: put it in"); expect(screen.queryByTestId("seat-submit")).toBeNull(); expect(screen.getByTestId("seat-lever-block").textContent).not.toMatch(/has room|Only 1×/); /* one reason at a time */ });
});

describe("the keys", () => {
  it("L and S choose the side and put the cursor into the amount; the letter is not typed", () => {
    render(<Page d={desk()} />); expect(fireEvent.keyDown(document.body, { key: "s" })).toBe(false); expect([side("seat-side-long"), side("seat-side-short")]).toEqual(["false", "true"]); expect(document.activeElement).toBe(el("seat-money"));
    el("seat-money").blur(); fireEvent.keyDown(document.body, { key: "L" }); expect(side("seat-side-long")).toBe("true"); expect(document.activeElement).toBe(el("seat-money"));
  });
  it("they reach the other box of a position's other side too", () => {
    render(<Page d={desk({ view: held("long", U), mayTrade: true })} />); fireEvent.keyDown(document.body, { key: "s" }); expect(document.activeElement).toBe(el("seat-size-input"));
  });
  it("not while somebody types, not with a command key, not under a window, not while the order is out", () => {
    render(<Page d={desk({ trade: () => new Promise(() => {}) })} />); el("seat-money").focus(); fireEvent.keyDown(el("seat-money"), { key: "s" }); fireEvent.keyDown(document.body, { key: "s", metaKey: true }); fireEvent.keyDown(document.body, { key: "s", ctrlKey: true }); expect(side("seat-side-long")).toBe("true");
    const over = document.body.appendChild(Object.assign(document.createElement("div"), { role: "dialog" })); over.setAttribute("role", "dialog"); over.setAttribute("aria-modal", "true"); fireEvent.keyDown(document.body, { key: "s" }); expect(side("seat-side-long")).toBe("true"); over.remove();
    type("100"); fireEvent.click(el("seat-submit")); fireEvent.keyDown(document.body, { key: "s" }); expect(side("seat-side-long")).toBe("true");
  });
  it("Enter in the amount goes to the button and orders nothing; a key held down stays there; an order that cannot go keeps the cursor", () => {
    render(<Page d={desk()} />); el("seat-money").focus(); fireEvent.keyDown(el("seat-money"), { key: "Enter" }); expect(document.activeElement).toBe(el("seat-money")); // nothing typed: the button is off
    type("100"); fireEvent.keyDown(el("seat-money"), { key: "Enter", repeat: true }); expect(document.activeElement).toBe(el("seat-money"));
    fireEvent.keyDown(el("seat-money"), { key: "Enter" }); expect(document.activeElement).toBe(el("seat-submit")); expect(sent).toEqual([]);
    // the browser turns Enter on a button into a click unless it is told not to: a repeat is told so, a new press is not
    expect(fireEvent.keyDown(el("seat-submit"), { key: "Enter", repeat: true })).toBe(false); expect(fireEvent.keyDown(el("seat-submit"), { key: "Enter" })).toBe(true);
  });
});

describe("after the press", () => {
  const good = (text_: string, o: object = {}) => ({ tone: "good", stage: "confirmed", ms: 1_300, text: text_, ...o });
  it("a confirmed fill of this box's own press stands on the button for two seconds and cannot be pressed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const r = render(<Page d={desk({ trade: async (w: never, first?: { done?: (x: string) => void }, done?: (x: string) => void) => { sent.push(w); first?.done?.("landed"); done?.("landed"); return true; } })} />); type("100"); await act(async () => { fireEvent.click(el("seat-submit")); });
    r.rerender(<Page d={desk({ status: good("Long 1 NEET at $100.20") })} />); expect(text("seat-submit")).toBe("In at 100.20, 1.3 s"); expect(el("seat-submit").className).toMatch(/bg-track!/); expect(el("seat-submit").className).not.toMatch(/bg-(act|long|short)\b/); const n = sent.length; fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(n);
    act(() => { vi.advanceTimersByTime(DONE_MS + 1); }); expect(text("seat-submit")).toBe("Enter an amount");
  });
  it("a fill that somebody else's press made, one that is not confirmed and one that failed are not said there", () => {
    const r = render(<Page d={desk()} />); r.rerender(<Page d={desk({ status: good("Long 1 NEET at $100.20") })} />); expect(text("seat-submit")).toBe("Enter an amount");
    for (const s of [good("Long 1 NEET at $100.20", { stage: "filled" }), { tone: "bad", text: "The price moved too far." }]) { type("100"); clock += 10_000; fireEvent.click(el("seat-submit")); r.rerender(<Page d={desk({ status: s })} />); expect(text("seat-submit")).not.toMatch(/^In at/); }
  });
  it("a box that still waits for its answer says that and nothing of a fill: never both", async () => {
    const r = render(<Page d={desk({ trade: async () => true })} />); type("100"); await act(async () => { fireEvent.click(el("seat-submit")); }); // nobody has said what became of it
    r.rerender(<Page d={desk({ status: good("Long 1 NEET at $100.20") })} />); expect(text("seat-wait")).toMatch(/not finished/); expect(text("seat-submit")).not.toMatch(/^In at/);
  });
  it("the words on the button are those of the press while it is out", () => {
    const r = render(<Page d={desk({ trade: () => new Promise(() => {}) })} />); type("100"); const said = text("seat-submit")!; fireEvent.click(el("seat-submit"));
    r.rerender(<Page d={desk({ busy: "buy", lane: { alive: 3, away: false, slot: 1000n, prices: [2n * P, 2n * P, 2n * P], capUsd: 10_000n * U, minUsd: 5n * U } })} />); expect(text("seat-submit")).toContain(said); expect(el("seat-submit").disabled).toBe(true);
  });
});

describe("what cannot be known or done is not shown", () => {
  it("without a price no size and no funding, and nobody without a position is told to close", () => {
    render(<Page d={desk()} it={item({ priceCheck: "old", funding: { kind: "relay", rateE6: -250n, dtSlots: 1n } })} />); type("50"); expect([text("seat-size"), text("seat-expected"), text("seat-funding"), text("seat-cost")]).toEqual(["–", "–", "–", "–"]); expect(text("seat-stop")).toBe("No fresh price on chain right now, so nothing can be opened."); cleanup(); __forgetTypedForTest();
    render(<Page d={desk({ view: held("long", U), mayTrade: true })} it={item({ priceCheck: "old" })} />); type("50"); expect(text("seat-stop")).toMatch(/You can ask to close/);
  });
  it("a side that can open nothing, and one that only takes away, are grey; it is red again where the order turns round", () => {
    const grey = (id: string) => /bg-track/.test(el(id).className) && !/bg-(long|short)\b/.test(el(id).className);
    for (const it0 of [item({ halted: true }), item({ priceCheck: "old" }), item({ coreState: { maxOi: 800_000n, oiLong: 800_000n, oiShort: 0n } })]) { render(<Page d={desk()} it={it0} />); expect(grey("seat-side-long")).toBe(true); cleanup(); __forgetTypedForTest(); }
    render(<Page d={desk({ view: held("long", U), mayTrade: true })} />); fireEvent.click(el("seat-side-short")); expect(grey("seat-side-short")).toBe(true); type("50", "seat-size-input"); expect(el("seat-submit").className).toMatch(/bg-act\b/);
    type("160", "seat-size-input"); expect([text("seat-submit")!.slice(0, 15), text("seat-side-short")]).toEqual(["Close and short", "Turn short"]); expect(grey("seat-side-short")).toBe(false); expect(el("seat-submit").className).toMatch(/bg-short\b/);
  });
  it("that fast trading is down is said once", () => {
    const d = (o: object) => desk({ lane: { alive: 0, away: true, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, ...o }), seen = () => { const c = document.body.cloneNode(true) as HTMLElement; c.querySelectorAll(".sr-only,[hidden]").forEach((e) => e.remove()); return (c.textContent!.match(/Fast trading is down/g) ?? []).length; };
    render(<Page d={d({})} />); expect(seen()).toBe(1); cleanup(); render(<Page d={d({ view: held("long", U), mayTrade: true })} />); expect(seen()).toBe(1); expect(text("seat-away")).toBe("Fast trading is down. You can close with your wallet.");
  });
});

describe("the close sheet", () => {
  const seen = (o: object = {}) => desk({ view: held("long", U), mayTrade: true, ...o });
  it("what one gets is asked for the part that is chosen, at the price it closes at", () => {
    const comes = vi.fn((q: bigint, px: bigint) => ({ out: (q * px) / U / 2n, owed: 0n })); render(<SeatClose it={item()} d={seen({ comes })} />); expect(comes).toHaveBeenLastCalledWith(U, P); expect(text("seat-close-gets")).toContain("$50.00");
    fireEvent.click(el("seat-close-50")); expect(comes).toHaveBeenLastCalledWith(U / 2n, P); expect(text("seat-close-gets")).toContain("$25.00"); fireEvent.click(el("seat-close-25")); expect(comes).toHaveBeenLastCalledWith(U / 4n, P); expect(text("seat-close-gets")).toContain("$12.50");
  });
  it("without a price only the floor of the wallet's way is in sight, and it is the one that is signed; the servers' has its own beside its button", async () => {
    const asked: unknown[] = []; render(<SeatClose it={item()} d={seen({ askClose: async (w: bigint) => { asked.push(w); return true; }, lane: { alive: 3, away: false, slot: 1000n, prices: [], capUsd: 10_000n * U, minUsd: 5n * U } })} />);
    const fold = el("seat-servers") as unknown as HTMLDetailsElement; expect(fold.open).toBe(false); expect([...document.querySelectorAll("p,div,span")].filter((e) => !fold.contains(e) && e.children.length === 0 && /Never below/.test(e.textContent!)).length).toBeLessThanOrEqual(1); expect(fold.contains(el("seat-close-worst"))).toBe(true); expect(fold.contains(el("seat-close"))).toBe(true); expect(fold.contains(el("seat-ask-worst"))).toBe(false);
    await act(async () => { fireEvent.click(el("seat-ask-close")); }); expect(asked).toEqual([(P * 9_000n) / 10_000n]); expect(text("seat-ask-worst")).toContain("Never below 90.00");
  });
});

describe("a wallet without money", () => {
  it("the button gets some, whatever is typed, and orders nothing", () => { acc.tokenBalance = 0n; render(<Page d={desk()} />); type("100"); expect(screen.queryByTestId("seat-submit")).toBeNull(); fireEvent.click(el("seat-faucet")); expect([acc.claims, sent]).toEqual([1, []]); });
});

describe("the button does not move", () => {
  /** what stands above the button: its rows, without what is in them; what is folded takes no place */
  const rows = () => [...el("seat-room-above").children].filter((x) => !(x as HTMLElement).hidden).map((x) => [...x.children].map((y) => y.tagName).join());
  it("the same rows stand above it when nothing, something, too much and too little is typed, and on a full side; every notice comes below", () => {
    render(<Page d={desk()} it={tight} />); const was = rows();
    for (const v of ["1", "50", "500", "9999", "abc", ""]) { type(v); expect(rows(), v).toEqual(was); expect(el("seat-room-above").querySelector('[data-testid="seat-stop"],[data-testid="seat-flip"],[data-testid="seat-wait"],[data-testid="seat-rent"]'), v).toBeNull(); }
    cleanup(); __forgetTypedForTest(); render(<Page d={desk()} it={item({ coreState: { maxOi: 800_000n, oiLong: 800_000n, oiShort: 0n } })} />); expect(rows()).toEqual(was);
  });
});

describe("the sheet of a phone", () => {
  it("while the keyboard is up only side, amount, liquidation and button have room above the button; the button is its own row, that can stick", () => {
    render(<Page d={desk()} />); type("100");
    const above = screen.getByTestId("seat-room-above"), slim = (el: Element | null) => !!el?.closest(".in-data-tight\\:hidden");
    for (const id of ["seat-money-pct-25", "seat-cost-parts", "seat-size", "seat-expected", "seat-funding"]) expect(slim(screen.getByTestId(id)), id).toBe(true);
    for (const id of ["seat-money", "seat-liq", "seat-cost", "seat-side-long"]) expect(slim(screen.getByTestId(id)), id).toBe(false);
    expect(slim(above.querySelector('[role="slider"],input[type="range"]'))).toBe(true); expect(above.className).toContain("in-data-tight:min-h-0!");
    const foot = screen.getByTestId("seat-foot"); expect(foot.contains(screen.getByTestId("seat-submit"))).toBe(true); expect(foot.className).toContain("max-md:sticky"); expect(foot.parentElement).toBe(screen.getByTestId("seat-ticket"));
  });
});

describe("one figure", () => {
  it("the room that the offer names is the position beside it, and the field is marked", () => {
    const ahead = (P * 1006n) / 1000n; // the price now runs ahead of the mark: room and position part by a few cents
    for (const [maxOi, oiLong] of [[800_000n, 0n], [777_777n, 0n], [2_000_000n, 1_853_111n], [5_000_000n, 4_853_333n], [3_333_333n, 3_000_000n]] as const) {
      render(<Page d={desk({ lane: { ...desk().lane, prices: [ahead, ahead, ahead] } })} it={item({ coreState: { maxOi, oiLong, oiShort: 0n } })} />); type("900");
      expect(text("seat-use-less"), String(maxOi)).toContain(`Room for ${text("seat-size")!.match(/^\$[\d.,]+\.\d\d/)![0]}: `); cleanup(); __forgetTypedForTest();
    }
  });
  it("a fault marks the field without a line of words", () => {
    render(<Page d={desk()} />); type("1,5"); expect(screen.getByTestId("seat-money").getAttribute("aria-invalid")).toBe("true"); type("100"); expect(screen.getByTestId("seat-money").getAttribute("aria-invalid")).toBeNull();
  });
});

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
  it("a step of the leverage between finger down and up is less than two per cent, and orders nothing all the same", () => {
    const ten = { ...F, cfg: { ...F.cfg, ceilX100: 1_000n, lLaunch: 1_000n }, market: { ...F.market, imBps: 1_000n, mmBps: 500n } }, large = item({ limitsInput: ten, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, coreState: { maxOi: 60_000_000n, oiLong: 0n, oiShort: 0n } }), slide = (x: string) => fireEvent.change(screen.getByRole("slider"), { target: { value: x } }); render(<Page d={desk()} it={large} />); type("100"); slide("8"); wait(); expect(text("seat-submit")).toMatch(/\$7\d\d\./); const was = text("seat-submit");
    fireEvent.pointerDown(el("seat-submit")); slide("8.1"); expect(text("seat-submit")).not.toBe(was); fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
    fireEvent.pointerDown(el("seat-submit")); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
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
    fireEvent.pointerDown(el("seat-close")); r.rerender(<SeatClose it={item()} d={d(U / 2n)} />); expect(text("seat-close-size")).toBe("$50.00"); fireEvent.click(el("seat-close")); expect(shares).toEqual([100]);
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
  it("held on the offer while the room grows: no order, also after a while", () => {
    const r = render(<Page d={desk()} it={tight} />); type("500"); fireEvent.pointerDown(el("seat-use-less")); r.rerender(<Page d={desk()} />); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("the price moves a little under the finger: that is the same order", () => {
    const r = render(<Page d={desk()} />); type("100"); wait(); fireEvent.pointerDown(el("seat-submit")); const p = (P * 1005n) / 1000n;
    r.rerender(<Page d={desk({ lane: { ...desk().lane, prices: [p, p, p] } })} it={item({ markPrice: p })} />); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
  it("Space is held on it: the same question", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); fireEvent.keyDown(el("seat-submit"), { key: " " }); r.rerender(<Page d={long((U * 4n) / 10n)} />); clock += 5_000; fireEvent.click(el("seat-submit")); expect(sent).toEqual([]);
  });
  it("money that was typed for one side is no order for the other one when the position has gone", () => {
    const r = render(<Page d={long(U)} />); type("500"); fireEvent.click(el("seat-side-short")); r.rerender(<Page d={desk({ mayTrade: true })} />);
    expect(el("seat-money").value).toBe(""); expect(text("seat-submit")).toBe("Enter an amount"); expect(el("seat-submit").disabled).toBe(true);
  });
  it("closing: a part that has become too small is not turned into all of it", () => {
    const shares: number[] = [], d = (size: bigint, minUsd = 5n * U) => desk({ view: held("long", size), mayTrade: true, lane: { ...desk().lane, minUsd }, close: async (_: bigint, s: number) => { shares.push(s); return true; } });
    const r = render(<SeatClose it={item()} d={d(U)} />); fireEvent.click(el("seat-close-50")); r.rerender(<SeatClose it={item()} d={d(U / 100n)} />);
    expect(text("seat-close")).toBe("That part is too small now"); fireEvent.click(el("seat-close")); expect(shares).toEqual([]);
    fireEvent.click(el("seat-close-100")); expect(text("seat-close")).toBe("Close all"); fireEvent.click(el("seat-close")); expect(shares).toEqual([100]);
  });
  it("the second question of a close stands under its button: nothing comes under a second tap", () => {
    const far = (P * 12n) / 10n; render(<SeatClose it={item()} d={desk({ view: held("short", U), mayTrade: true, lane: { ...desk().lane, prices: [far, far, far] }, far: { share: 100 } })} />);
    expect(el("seat-close").compareDocumentPosition(screen.getByTestId("seat-far")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("the same amount typed again after an order is a new order: other money behind it does not hold it back", () => {
    const r = render(<Page d={desk({ mayTrade: true })} />); type("50"); wait(); type(""); const p = (P * 11n) / 10n;
    r.rerender(<Page d={desk({ mayTrade: true, lane: { ...desk().lane, prices: [p, p, p] } })} it={item({ markPrice: p })} />); type("50"); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1); expect(text("seat-held")).toBeNull();
  });
  it("off and on again with nothing typed is no new order: a pause where it became another one", () => {
    const r = render(<Page d={long(U)} />); reduce("50"); r.rerender(<Page d={{ ...long((U * 4n) / 10n), busy: "deposit" } as SeatDesk} />); r.rerender(<Page d={long((U * 4n) / 10n)} />);
    fireEvent.click(el("seat-submit")); expect(sent).toEqual([]); wait(); fireEvent.click(el("seat-submit")); expect(sent).toHaveLength(1);
  });
});

describe("the liquidation before and after", () => {
  const seat = (liqPrice: bigint) => { const v = held("long", U); return { ...v, account: { ...v.account, positions: v.account.positions.map((x) => ({ ...x, health: { status: "healthy", liqPrice } })) } }; };
  it("both where they differ, one where they read the same", () => {
    render(<Page d={desk({ view: seat(P / 2n), mayTrade: true })} />); type("100"); const both = text("seat-liq")!; expect(both).toMatch(/^.+ → .+$/); cleanup(); __forgetTypedForTest();
    const now = both.split(" → ")[1]!; expect(now).toMatch(/^(near 0|[\d.]+)$/); render(<Page d={desk({ view: seat(now === "near 0" ? P / 500n : BigInt(Math.round(Number(now) * 1e6))), mayTrade: true })} />); type("100"); expect(text("seat-liq")).toBe(now);
  });
});

describe("what somebody has to know stays with the button", () => {
  it("turning round is said inside the row that sticks to the foot of a phone", () => {
    render(<Page d={desk({ view: held("long", U), mayTrade: true })} />); fireEvent.click(el("seat-side-short")); type("150", "seat-size-input");
    expect(screen.getByTestId("seat-foot").contains(screen.getByTestId("seat-flip"))).toBe(true);
  });
  it("beside the offer the whole position is the one that the offer leads to", () => {
    const d = desk({ view: { ...held("long", U / 4n), account: { ...held("long", U / 4n).account, equity: 25n * U, capital: 25n * U } }, mayTrade: true }), it0 = item({ coreState: { maxOi: 1_050_000n, oiLong: 250_000n, oiShort: 0n } });
    render(<Page d={d} it={it0} />); type("500"); const all = () => screen.getByTestId("seat-size-all").parentElement!.textContent!, offer = text("seat-use-less"), beside = all(); expect(offer).toMatch(/^Room for/); wait_(); fireEvent.click(el("seat-use-less")); expect(text("seat-submit")).toMatch(/^Long/);
    const lev = (s: string | null) => Number(/([\d.]+)×/.exec(s!)![1]); expect(beside).toContain("in all $105"); expect(Math.abs(lev(all()) - lev(beside))).toBeLessThanOrEqual(0.1);
  });
});
function wait_() { clock += CALM_MS; }
