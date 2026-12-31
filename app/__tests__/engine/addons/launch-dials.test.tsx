// @vitest-environment happy-dom
/** The dials of the launch page: turned with the mouse, swiped with a finger, pressed, moved with the keyboard and typed; and what they show is what the launch gets. */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Dial, nearestStop, placeOf, stepFrom } from "@/components/lean/addons/Dial";
import { BUFFER_STOPS, grouped, LaunchSettings, LEVERAGE_STOPS, LIQUIDITY_STOPS, SPREAD_STOPS, ungrouped } from "@/components/lean/addons/LaunchSettings";
import { choiceProblems, U } from "@/lib/engine/addons/token-launch";
import { CAP_SHARE_BPS } from "@/lib/engine/addons/token-launch/terms";
import { parseUnits } from "@/lib/engine/units";
import { RULES } from "@/lib/feeds/rules";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const knob = (id: string) => screen.getByTestId(`${id}-knob`), inputOf = (id: string) => screen.getByTestId(id) as HTMLInputElement, off = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;
/** the number drawn over the box while nobody types in it */
const shown = (id: string) => inputOf(id).nextElementSibling!.textContent;
const split = { protocolBps: 2_000n, bufferBps: 1_200n, liquidityBps: 0n, bufDelay: 100n, bufCooldown: 100n } as never;
const terms = { spreadBps: 100, oiCapUsd: 1_000_000 } as never;
/** the settings as the page holds them; `now()` is what a press would send */
function open({ busy = false, depth = 50_000_000 as number | null } = {}) {
  let now!: { lp: string; buf: string; spread: number; lev: bigint | undefined };
  const Page = () => {
    const [lp, setLp] = useState("1000"), [buf, setBuf] = useState("200"), [spread, setSpread] = useState(100), [lev, setLev] = useState<bigint | undefined>(undefined); now = { lp, buf, spread, lev };
    return <LaunchSettings terms={terms} depthUsd={depth} lp={lp} setLp={setLp} buf={buf} setBuf={setBuf} spreadBps={spread} setSpread={setSpread} maxLevX100={lev} setMaxLev={setLev} split={split} busy={busy} />;
  };
  render(<Page />);
  return () => ({ spreadBps: BigInt(now.spread), lpAmount: parseUnits(now.lp, 6) ?? 0n, bufAmount: parseUnits(now.buf, 6) ?? 0n, ...(now.lev === undefined ? {} : { maxLevX100: now.lev }) });
}
/** a place on the ring of a 176 px dial at (0, 0): 0 = its first stop, 1 = its last */
const at = (part: number) => { const a = ((135 + 270 * part) * Math.PI) / 180; return { clientX: 88 + 60 * Math.cos(a), clientY: 88 + 60 * Math.sin(a) }; };
const sized = (el: HTMLElement) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 176, height: 176, right: 176, bottom: 176, x: 0, y: 0, toJSON: () => ({}) }); return el; };
const mouse = { pointerId: 1, pointerType: "mouse", button: 0 }, touch = { pointerId: 2, pointerType: "touch", button: 0 };

describe("the stops", () => {
  const s = [10, 20, 40];
  it("a value has its place, also between two stops and outside them", () => { expect([5, 10, 15, 20, 30, 40, 99, NaN].map((v) => placeOf(s, v))).toEqual([0, 0, 0.5, 1, 1.5, 2, 2, 0]); });
  it("a typed value beyond an end is not pulled the wrong way by a key", () => { const s = [100, 500, 1_000]; expect([stepFrom(s, 50, -1), stepFrom(s, 200_000, 1), stepFrom(s, 50, -3), stepFrom(s, 200_000, 3)]).toEqual([50, 200_000, 50, 200_000]); expect([stepFrom(s, 50, 1), stepFrom(s, 200_000, -1)]).toEqual([500, 500]); });
  it("a step from between two stops goes to the next one in that direction, and stops at the ends", () => { expect([stepFrom(s, 15, 1), stepFrom(s, 15, -1), stepFrom(s, 20, 1), stepFrom(s, 20, -1), stepFrom(s, 40, 1), stepFrom(s, 10, -1), stepFrom(s, 10, 9), stepFrom(s, 500, -1)]).toEqual([20, 10, 40, 10, 40, 10, 40, 20]); });
  it("a typed value counts as the nearest", () => { expect([0, 14, 29, 31, 500].map((v) => nearestStop(s, v))).toEqual([10, 10, 20, 40, 40]); });
  it("every value a dial stops at is one the launch takes", () => {
    const ok = { spreadBps: 100n, lpAmount: 1_000n * U, bufAmount: 200n * U }, none = (c: object) => expect(choiceProblems({ ...ok, ...c }, undefined)).toEqual([]);
    LIQUIDITY_STOPS.forEach((v) => none({ lpAmount: BigInt(v) * U })); BUFFER_STOPS.forEach((v) => none({ bufAmount: BigInt(v) * U })); SPREAD_STOPS.forEach((v) => none({ spreadBps: BigInt(v) })); LEVERAGE_STOPS.forEach((v) => none({ maxLevX100: BigInt(v * 100) }));
    expect(LEVERAGE_STOPS).toEqual([2, 3, 4, 5]);
  });
});

describe("typing", () => {
  it("the amounts take any number, also with commas, and it is sent exactly", () => {
    const now = open(); fireEvent.change(inputOf("launch-lp"), { target: { value: "1234.56" } }); expect(shown("launch-lp")).toBe("1,234.56"); expect(now().lpAmount).toBe(1_234_560_000n);
    fireEvent.change(inputOf("launch-lp"), { target: { value: "$250,000" } }); expect([inputOf("launch-lp").value, shown("launch-lp")]).toEqual(["250000", "250,000"]); expect(now().lpAmount).toBe(250_000n * U); expect(knob("dial-liquidity").getAttribute("aria-valuenow")).toBe("100000"); expect(off("dial-liquidity-more")).toBe(true);
    fireEvent.change(inputOf("launch-buffer"), { target: { value: "75.5" } }); expect(now().bufAmount).toBe(75_500_000n);
  });
  it("going into a box does not change what is in it, so that what was selected is typed over and not added to", () => { open(); const b = inputOf("launch-lp"); expect(b.value).toBe("1000"); fireEvent.focus(b); expect(b.value).toBe("1000"); fireEvent.blur(b); expect(b.value).toBe("1000"); expect(shown("launch-lp")).toBe("1,000"); });
  it("nothing typed is no amount: it is never sent as another number", () => { const now = open(); for (const v of ["", "abc", "1,00", "1.2.3"]) { fireEvent.change(inputOf("launch-lp"), { target: { value: v } }); expect(now().lpAmount).toBe(0n); expect(inputOf("launch-lp").value).toBe(v); } });
  it("commas only where they belong", () => { expect(["1,000", "12,345.6", "1,00", "1000", "$5,000"].map(ungrouped)).toEqual(["1000", "12345.6", "1,00", "1000", "5000"]); expect(["1000", "1234567.5", "999", "", "x"].map(grouped)).toEqual(["1,000", "1,234,567.5", "999", "", "x"]); });
  it("spread and leverage go to the nearest value there is, and show it at once", () => {
    const now = open(), s = inputOf("launch-spread"), l = inputOf("launch-maxlev"); expect([s.value, l.value]).toEqual(["1%", "5×"]);
    fireEvent.change(s, { target: { value: "2.4" } }); expect(now().spreadBps).toBe(250n); expect(s.value).toBe("2.5%"); fireEvent.blur(s); expect(s.value).toBe("2.5%");
    fireEvent.change(s, { target: { value: "50" } }); fireEvent.blur(s); expect(s.value).toBe("3%"); expect(now().spreadBps).toBe(300n);
    fireEvent.change(l, { target: { value: "3" } }); fireEvent.blur(l); expect(l.value).toBe("3×"); expect(now().maxLevX100).toBe(300n);
    fireEvent.change(l, { target: { value: "100" } }); fireEvent.blur(l); expect(l.value).toBe("5×"); expect(now().maxLevX100).toBeUndefined(); // the most there is = automatic
    fireEvent.change(l, { target: { value: "" } }); fireEvent.blur(l); expect(l.value).toBe("5×");
  });
});

describe("turning", () => {
  it("the mouse takes the knob to the place under it, and only while it is held", () => {
    const now = open(), k = sized(knob("dial-liquidity")), n = LIQUIDITY_STOPS.length - 1; fireEvent.pointerMove(k, { ...mouse, ...at(1) }); expect(now().lpAmount).toBe(1_000n * U);
    fireEvent.pointerDown(k, { ...mouse, ...at(9 / n) }); expect(now().lpAmount).toBe(5_000n * U); expect(shown("launch-lp")).toBe("5,000"); fireEvent.pointerMove(k, { ...mouse, ...at(13 / n) }); expect(now().lpAmount).toBe(20_000n * U);
    fireEvent.pointerUp(k, mouse); fireEvent.pointerMove(k, { ...mouse, ...at(0) }); expect(now().lpAmount).toBe(20_000n * U);
  });
  it("through the gap at the bottom it does not jump from the most to the least", () => {
    const now = open(), k = sized(knob("dial-liquidity")); fireEvent.pointerDown(k, { ...mouse, ...at(0.97) }); fireEvent.pointerMove(k, { ...mouse, ...at(1.04) }); fireEvent.pointerMove(k, { ...mouse, ...at(1.3) }); fireEvent.pointerMove(k, { ...mouse, ...at(0.02) }); expect(now().lpAmount).toBe(100_000n * U);
  });
  it("a finger moves it from side to side; a tap changes nothing, and up and down is the page's", () => {
    const now = open(), k = sized(knob("dial-spread")); expect(k.style.touchAction).toBe("pan-y");
    fireEvent.pointerDown(k, { ...touch, ...at(1) }); fireEvent.pointerUp(k, touch); expect(now().spreadBps).toBe(100n);
    fireEvent.pointerDown(k, { ...touch, clientX: 50, clientY: 50 }); fireEvent.pointerMove(k, { ...touch, clientX: 55, clientY: 200 }); expect(now().spreadBps).toBe(100n);
    fireEvent.pointerMove(k, { ...touch, clientX: 160, clientY: 50 }); expect(now().spreadBps).toBe(200n); fireEvent.pointerMove(k, { ...touch, clientX: 900, clientY: 50 }); expect(now().spreadBps).toBe(300n); fireEvent.pointerMove(k, { ...touch, clientX: -900, clientY: 50 }); expect(now().spreadBps).toBe(100n);
  });
  it("less and more go one stop, and are off at the ends", () => {
    const now = open(); expect(off("dial-spread-less")).toBe(true); expect(off("dial-lev-more")).toBe(true); fireEvent.click(screen.getByTestId("dial-spread-more")); expect(now().spreadBps).toBe(150n); expect(off("dial-spread-less")).toBe(false);
    fireEvent.click(screen.getByTestId("dial-lev-less")); expect(now().maxLevX100).toBe(400n); fireEvent.click(screen.getByTestId("dial-buffer-less")); expect(now().bufAmount).toBe(150n * U);
  });
});

describe("the keyboard", () => {
  it("arrows, page keys, Home and End; it says its value in words", () => {
    const now = open(), k = knob("dial-liquidity"), press = (key: string) => { fireEvent.keyDown(k, { key }); return now().lpAmount / U; }; expect(k.getAttribute("role")).toBe("slider"); expect(k.tabIndex).toBe(0); expect(k.getAttribute("aria-valuetext")).toBe("1,000 USDC");
    expect([press("ArrowUp"), press("ArrowRight"), press("ArrowDown"), press("PageUp"), press("PageDown"), press("Home"), press("ArrowLeft"), press("End"), press("ArrowUp")]).toEqual([1_500n, 2_000n, 1_500n, 5_000n, 1_500n, 100n, 100n, 100_000n, 100_000n]);
    expect(press("a")).toBe(100_000n);
  });
  it("while a launch runs nothing moves", () => {
    const now = open({ busy: true }), k = sized(knob("dial-liquidity")), before = now(); fireEvent.keyDown(k, { key: "End" }); fireEvent.pointerDown(k, { ...mouse, ...at(1) }); expect(now()).toEqual(before); expect(k.tabIndex).toBe(-1); expect([off("dial-liquidity-less"), off("dial-liquidity-more"), inputOf("launch-lp").disabled, inputOf("launch-spread").disabled]).toEqual([true, true, true, true]);
  });
  it("a value outside the stops is told as the end it lies beyond", () => { const change = vi.fn(); render(<Dial testid="d" label="X" stops={[1, 2, 3]} value={9} onChange={change} say={(v) => `${v}`}>9</Dial>); expect(knob("d").getAttribute("aria-valuenow")).toBe("3"); fireEvent.keyDown(knob("d"), { key: "ArrowDown" }); expect(change).toHaveBeenCalledWith(2); });
});

describe("the picture follows the dials", () => {
  it("size, leverage and earnings", () => {
    open(); const text = (id: string) => screen.getByTestId(id).textContent!, lit = () => [...screen.getByTestId("launch-stairs").children].map((c) => c.getAttribute("data-on")), put = (v: string) => fireEvent.change(inputOf("launch-lp"), { target: { value: v } });
    expect(text("launch-cap")).toContain("$200 a side"); expect(lit()).toEqual(["true", "false", "false"]); expect(text("launch-ladder")).toBe("Opens at 2×. 3× needs $5,000."); expect(text("launch-earn-net")).toBe("+$10.36");
    put("5000"); expect(lit()).toEqual(["true", "true", "false"]); expect(text("launch-ladder")).toBe("Opens at 2×, 3× after 1 trade. 5× needs $20,000."); put("20000"); expect(lit()).toEqual(["true", "true", "true"]); expect(text("launch-ladder")).toBe("Opens at 2×, 5× after 3 trades.");
    fireEvent.keyDown(knob("dial-lev"), { key: "Home" }); expect(text("launch-ladder")).toBe("Opens at 2×. Your cap."); fireEvent.keyDown(knob("dial-spread"), { key: "ArrowUp" }); expect(text("launch-earn-net")).toBe("+$15.36");
  });
  it("the ring and a sentence warn where the liquidity is too much for the token; not known is not warned about as if it were", () => {
    open({ depth: 200_000 }); expect(screen.getByTestId("dial-liquidity-warns")).toBeTruthy(); expect(screen.queryByTestId("launch-thin")).toBeNull(); fireEvent.keyDown(knob("dial-liquidity"), { key: "End" }); expect(screen.getByTestId("launch-thin").textContent).toContain("Too much for this token"); cleanup();
    open({ depth: null }); expect(screen.queryByTestId("dial-liquidity-warns")).toBeNull();
  });
  it("with a part for the liquidity the page says all four, and the net counts the liquidity's part", () => {
    render(<LaunchSettings terms={terms} depthUsd={null} lp="1000" setLp={vi.fn()} buf="200" setBuf={vi.fn()} spreadBps={100} setSpread={vi.fn()} maxLevX100={undefined} setMaxLev={vi.fn()} split={{ protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n, bufDelay: 100n, bufCooldown: 100n }} busy={false} />);
    expect(screen.getByTestId("launch-split").textContent).toBe("Fees: your vault 48%, you 16%, insurance fund 16%, protocol 20%");
    expect(screen.getByTestId("launch-earn-net").textContent).toBe("+$10.28"); // $10 spread + $0.32 to claim + $0.96 into the liquidity - $1 of fee the liquidity pays
  });
  it("no place for a choice of where the fees go: there is one split (decided 26 Dec)", () => {
    render(<LaunchSettings terms={terms} depthUsd={null} lp="1000" setLp={vi.fn()} buf="200" setBuf={vi.fn()} spreadBps={100} setSpread={vi.fn()} maxLevX100={undefined} setMaxLev={vi.fn()} split={split} busy={false} />);
    expect(screen.queryByTestId("launch-rewards")).toBeNull(); expect(screen.getByTestId("launch-split")).toBeTruthy();
  });
});

describe("how much traders can hold, in words", () => {
  const text = (id: string) => screen.getByTestId(id).textContent!;
  const help = () => { fireEvent.click(screen.getByRole("button", { name: /traders can hold/i })); return text("launch-cap"); };
  it("follows what the token's pools hold and trade, with a floor on devnet, and no word of hours", () => {
    open(); const t = help();
    expect(t).toContain("It depends on your vault, and is less after a loss. It also depends on how much the token's own pools hold and trade, up to a limit that is set at launch in tokens and does not follow the price. On devnet the pools' part has a floor, for test only."); expect(t).not.toMatch(/hour|starts small|up to \$200/);
    expect(t).not.toMatch(/[—–]|Jupiter/); expect(t).not.toContain("test only:");
  });
  it("says test only when the test floor is what decided", () => {
    open(); expect(screen.queryByTestId("launch-test-only")).toBeNull(); cleanup();
    render(<LaunchSettings terms={{ spreadBps: 100, oiCapUsd: 200, testOnly: true } as never} depthUsd={40_000} lp="1000" setLp={() => {}} buf="200" setBuf={() => {}} spreadBps={100} setSpread={() => {}} maxLevX100={undefined} setMaxLev={() => {}} split={split} busy={false} />);
    expect(text("launch-test-only")).toBe("test only");
    // here the test floor is the figure: nine tenths of what the price servers let the pools count for at least
    expect(text("launch-cap")).toContain(`$${(RULES.devnet.leastCapUsd * Number(CAP_SHARE_BPS)) / 10_000} a side`);
  });
  // what the page offers for pools of $11,000, $40,000 and more, the least it takes, both sides of the vault at which the floor begins to count, and much more
  it.each([["100", "$20"], ["340", "$68"], ["890", "$178"], ["900", "$180"], ["1000", "$180"], ["5000", "$180"], ["250000", "$180"]])("a vault of $%s on a thin token: no text of the page names a room for a side, the tile alone says %s", (lp, says) => {
    render(<LaunchSettings terms={{ spreadBps: 100, oiCapUsd: RULES.devnet.leastCapUsd, testOnly: true } as never} depthUsd={40_000} lp={lp} setLp={() => {}} buf="200" setBuf={() => {}} spreadBps={100} setSpread={() => {}} maxLevX100={undefined} setMaxLev={() => {}} split={split} busy={false} />);
    const tile = text("launch-cap"); expect(tile).toContain(`${says} a side`); expect(tile.match(/\$[\d,]+/g)).toEqual([says]); expect(Number(says.slice(1))).toBeLessThanOrEqual(Number(lp) / 5);
    // every note, paragraph and point of the list, sentence by sentence: what speaks of holding or of each side has no dollars and no share in it ("the other side" is the vault's, in the fees)
    const said = [...document.querySelectorAll("p, li, [role=note]")].flatMap((e) => e.textContent!.split(/\.\s/)).filter((s) => /\bhold\b|\b(each|a|per|either|one) side\b/i.test(s)); expect(said.length).toBeGreaterThan(2);
    expect(said.filter((s) => /\$\s?\d|\bfifth\b|\btenth\b|\bhalf\b|\d ?%/i.test(s))).toEqual([]);
  });
  it("the fund closes the market when losses use it up, not when it was taken out", () => {
    open(); expect(text("launch-buffer-effect")).toContain("Pays first when a trader owes more than they have. If losses use it up, the market closes and everyone is settled."); expect(text("launch-buffer-effect")).not.toContain("runs out");
  });
  it("says the creator's starting stake stays in while the market runs, and promises no timed leverage step", () => {
    open(); expect(text("launch-buffer-effect")).toContain("What you put in at launch stays in while the market runs, a rule of this site for now."); expect(text("launch-buffer-effect")).not.toContain("your part out");
    expect(text("launch-ladder-why")).not.toContain("15 minutes");
  });
});

/** asked for by David: the dial takes its middle once, at the press, so a page that moves under a still hand changes no value */
describe("the page moves under a hand that holds the dial", () => {
  /** the dial stands 30 px higher while the warning is there */
  const shifting = (el: HTMLElement) => { el.getBoundingClientRect = () => { const top = screen.queryByTestId("launch-thin") ? -30 : 0; return { left: 0, top, width: 176, height: 176, right: 176, bottom: 176 + top, x: 0, y: top, toJSON: () => ({}) }; }; return el; };
  const n = LIQUIDITY_STOPS.length - 1, over = at(11 / n);
  it("mouse: a drag over the limit keeps its value while the hand is still, and goes on from there", () => {
    const now = open({ depth: 200_000 }), k = shifting(knob("dial-liquidity"));
    fireEvent.pointerDown(k, { ...mouse, ...at(0.1) }); fireEvent.pointerMove(k, { ...mouse, ...at(0.4) }); fireEvent.pointerMove(k, { ...mouse, ...over }); expect(screen.getByTestId("launch-thin")).toBeTruthy();
    const taken = now().lpAmount; expect(taken).toBe(BigInt(LIQUIDITY_STOPS[11]!) * U);
    for (let i = 0; i < 4; i++) { fireEvent.pointerMove(k, { ...mouse, ...over }); expect(now().lpAmount).toBe(taken); }
    fireEvent.pointerMove(k, { ...mouse, ...at(9 / n) }); expect(now().lpAmount).toBe(BigInt(LIQUIDITY_STOPS[9]!) * U);
    fireEvent.pointerUp(k, mouse);
  });
  it("the next press takes the dial where it then is", () => {
    const now = open({ depth: 200_000 }), k = sized(knob("dial-liquidity"));
    fireEvent.pointerDown(k, { ...mouse, ...at(9 / n) }); fireEvent.pointerUp(k, mouse);
    k.getBoundingClientRect = () => ({ left: 0, top: -30, width: 176, height: 176, right: 176, bottom: 146, x: 0, y: -30, toJSON: () => ({}) });
    const p = at(9 / n); fireEvent.pointerDown(k, { ...mouse, clientX: p.clientX, clientY: p.clientY - 30 }); expect(now().lpAmount).toBe(BigInt(LIQUIDITY_STOPS[9]!) * U);
  });
  it("a finger and the keys read no place on the screen", () => {
    const now = open({ depth: 200_000 }), k = shifting(knob("dial-liquidity"));
    fireEvent.pointerDown(k, { ...touch, clientX: 20, clientY: 90 }); fireEvent.pointerMove(k, { ...touch, clientX: 130, clientY: 90 }); const taken = now().lpAmount;
    expect(screen.getByTestId("launch-thin")).toBeTruthy(); fireEvent.pointerMove(k, { ...touch, clientX: 130, clientY: 60 }); expect(now().lpAmount).toBe(taken); fireEvent.pointerUp(k, touch);
    fireEvent.keyDown(k, { key: "End" }); const most = now().lpAmount; fireEvent.keyDown(k, { key: "End" }); expect(now().lpAmount).toBe(most);
  });
  it("the warning's place is kept free while there is nothing to warn of", () => {
    open({ depth: 200_000 }); const room = screen.getByText(/^Too much for this token/);
    expect(room.className).toContain("invisible"); expect(room.getAttribute("aria-hidden")).toBe("true"); expect(screen.queryByTestId("launch-thin")).toBeNull();
    fireEvent.keyDown(knob("dial-liquidity"), { key: "End" });
    expect(screen.getByTestId("launch-thin")).toBe(room); expect(room.className).not.toContain("invisible"); expect(room.getAttribute("aria-hidden")).toBeNull();
  });
  it("and there is none where nothing can be warned of", () => { open({ depth: null }); expect(screen.queryByText(/^Too much for this token/)).toBeNull(); });
});
