/** the three rulers that lie down: the vault, where the money is, and every market by its move */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MoveStrip, ShareStrip, ValueRuler, inMove, logAt, logTicks, logValue, moveAt, moveBins, moveOf, nextStop, roundTwo, sharesOf, type MoveRange } from "@/components/lean/scale";

afterEach(cleanup);
const STOPS = [100, 200, 500, 1_000, 5_000, 100_000], U = 1_000_000n;
const wide = (el: Element, width: number) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 100, right: width, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect; };
// jsdom has no PointerEvent with coordinates of its own
const at = (x: number) => ({ clientX: x, pointerId: 1, button: 0 });

describe("the vault's ruler", () => {
  it("gives each ten times as much the same way, there and back", () => {
    expect(logAt(1_000, 100, 100_000)).toBeCloseTo(1 / 3, 9); expect(logAt(50, 100, 100_000)).toBe(0); expect(logAt(1e9, 100, 100_000)).toBe(1);
    for (const v of [100, 230, 5_000, 99_000]) expect(logValue(logAt(v, 100, 100_000), 100, 100_000)).toBeCloseTo(v, 6);
    expect(roundTwo(1_234, 100, 100_000)).toBe(1_200); expect(roundTwo(97, 100, 100_000)).toBe(100); expect(roundTwo(99_900, 100, 100_000)).toBe(100_000);
    const t = logTicks(100, 100_000); expect(t[0]!.v).toBe(100); expect(t.at(-1)!.v).toBe(100_000); expect(t.filter((x) => x.lead).map((x) => x.v)).toEqual([100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000]);
  });
  it("walks from stop to stop, also from between two, and leaves a typed amount beyond an end alone", () => {
    expect(nextStop(STOPS, 700, 1)).toBe(1_000); expect(nextStop(STOPS, 700, -1)).toBe(500); expect(nextStop(STOPS, 250_000, 1)).toBe(250_000); expect(nextStop(STOPS, 50, -1)).toBe(50);
  });
  it("a scroll whose last move and cancel arrive together leaves the amount as it was; a pencil is like a finger (money review H3, H6)", () => {
    const Page = () => { const [v, setV] = useState(1_000); return <><output data-testid="now">{v}</output><ValueRuler label="Vault" testid="v" min={100} max={100_000} stops={STOPS} value={v} onChange={setV} /></>; };
    render(<Page />); const el = screen.getByTestId("v"); wide(el, 1_056); const now = () => screen.getByTestId("now").textContent;
    for (const pointerType of ["touch", "pen"]) {
      act(() => { fireEvent.pointerDown(el, { ...at(700), pointerType }); }); expect(now(), pointerType).toBe("1000");
      act(() => { fireEvent.pointerMove(el, { ...at(730), pointerType }); fireEvent.pointerCancel(el, { ...at(730), pointerType }); }); expect(now(), pointerType).toBe("1000");
    }
  });
  it("a figure typed or keyed while a finger still pulls stays when the pull is taken back; a second finger changes nothing (money review S2, S3)", () => {
    const Page = () => { const [v, setV] = useState(1_000.999); return <><output data-testid="now">{v}</output><button onClick={() => setV(4_321.5)}>type</button><ValueRuler label="Vault" testid="v" min={100} max={100_000} stops={STOPS} value={v} onChange={setV} /></>; };
    render(<Page />); const el = screen.getByTestId("v"); wide(el, 1_056); const now = () => screen.getByTestId("now").textContent, finger = (x: number, o = {}) => ({ ...at(x), pointerType: "touch", pointerId: 1, isPrimary: true, ...o });
    fireEvent.pointerDown(el, finger(700)); fireEvent.pointerMove(el, finger(800)); fireEvent.click(screen.getByText("type")); fireEvent.pointerCancel(el, finger(800)); expect(now()).toBe("4321.5");
    fireEvent.pointerDown(el, finger(700)); fireEvent.pointerMove(el, finger(800)); fireEvent.keyDown(el, { key: "End" }); fireEvent.pointerCancel(el, finger(800)); expect(now()).toBe("100000");
    fireEvent.click(screen.getByText("type")); const second = { pointerId: 2, isPrimary: false };
    fireEvent.pointerDown(el, finger(700)); fireEvent.pointerMove(el, finger(800)); fireEvent.pointerDown(el, finger(300, second)); fireEvent.pointerMove(el, finger(100, second)); fireEvent.pointerCancel(el, finger(100, second)); expect(now()).not.toBe("4321.5"); fireEvent.pointerCancel(el, finger(800)); expect(now()).toBe("4321.5");
  });
  it("is pulled, keyed, and silent when it is locked", () => {
    const got = vi.fn(), ui = (o: { value: number; disabled?: boolean }) => <ValueRuler label="Vault" testid="v" min={100} max={100_000} stops={STOPS} onChange={got} marks={[{ at: 5_000, title: "3×", text: "from $5,000" }]} {...o} />;
    const r = render(ui({ value: 1_000 })), el = screen.getByTestId("v"); wide(el, 1_056); // 28 px stay free on both sides: 1,000 px for the scale
    expect(el.getAttribute("aria-valuetext")).toBe("$1,000");
    fireEvent.keyDown(el, { key: "ArrowRight" }); expect(got).toHaveBeenLastCalledWith(5_000); fireEvent.keyDown(el, { key: "Home" }); expect(got).toHaveBeenLastCalledWith(100);
    fireEvent.pointerDown(el, at(28 + 1_000)); expect(got).toHaveBeenLastCalledWith(100_000); fireEvent.pointerMove(el, at(0)); expect(got).toHaveBeenLastCalledWith(100);
    fireEvent.pointerUp(el, at(0)); got.mockClear(); fireEvent.pointerMove(el, at(500)); expect(got).not.toHaveBeenCalled();
    // a finger on its way down the page changes no amount (money review G1): it pulls after 8 px to the side, and what it moved goes back when the browser scrolls after all
    const finger = (x: number) => ({ ...at(x), pointerType: "touch" });
    fireEvent.pointerDown(el, finger(800)); fireEvent.pointerMove(el, finger(805)); fireEvent.pointerCancel(el, finger(805)); expect(got).not.toHaveBeenCalled();
    fireEvent.pointerDown(el, finger(800)); fireEvent.pointerUp(el, finger(800)); expect(got).not.toHaveBeenCalled();
    fireEvent.pointerDown(el, finger(800)); fireEvent.pointerMove(el, finger(28 + 1_000)); expect(got).toHaveBeenLastCalledWith(100_000); r.rerender(ui({ value: 100_000 })); fireEvent.pointerCancel(el, finger(0)); expect(got).toHaveBeenLastCalledWith(1_000);
    fireEvent.pointerDown(el, finger(800)); fireEvent.pointerMove(el, finger(0)); expect(got).toHaveBeenLastCalledWith(100); fireEvent.pointerUp(el, finger(0)); got.mockClear();
    r.rerender(ui({ value: 1_000, disabled: true })); fireEvent.keyDown(el, { key: "End" }); fireEvent.pointerDown(el, at(900)); expect(got).not.toHaveBeenCalled(); expect(el.getAttribute("tabindex")).toBe("-1");
  });
});

describe("where the money is", () => {
  it("is true to size; with a part that could not be read there is a dash and no bar at all", () => {
    expect(sharesOf([{ v: 75n * U }, { v: 25n * U }, { v: null }, { v: 0n }])).toEqual([75, 25, 0, 0]); expect(sharesOf([{ v: 0n }, { v: undefined }])).toEqual([0, 0]);
    render(<ShareStrip label="Where it is" testid="s" parts={[{ id: "wallet", label: "In the wallet", v: 75n * U }, { id: "trades", label: "In trades", v: 25n * U }, { id: "staked", label: "Staked", v: null }]} />);
    expect(document.querySelectorAll("[data-part]")).toHaveLength(0);
    expect(screen.getByTestId("s-wallet").textContent).toBe("$75.00"); expect(screen.getByTestId("s-staked").textContent).toBe("–");
    cleanup(); render(<ShareStrip label="Where it is" testid="s" parts={[{ id: "wallet", label: "In the wallet", v: 75n * U }, { id: "trades", label: "In trades", v: 25n * U }, { id: "staked", label: "Staked", v: 0n }]} />);
    expect([...document.querySelectorAll("[data-part]")].map((e) => e.getAttribute("data-part"))).toEqual(["wallet", "trades"]);
  });
});

describe("every market by its move", () => {
  it("has 0 in the middle, gives small moves the room, and is the same there and back", () => {
    expect(moveAt(0)).toBe(0.5); expect(moveAt(-100)).toBe(0); expect(moveAt(4_000)).toBe(1); expect(moveAt(10) - 0.5).toBeGreaterThan(0.2);
    for (const v of [-80, -3, 0.4, 25]) expect(moveOf(moveAt(v))).toBeCloseTo(v, 6);
  });
  it("counts each market once and says how many have no figure", () => {
    const b = moveBins([0, 0.01, -50, 900, null, undefined, NaN], 100); expect([...b.n].reduce((a, x) => a + x, 0)).toBe(4); expect(b.none).toBe(3); expect(b.n[99]).toBe(1); expect(b.most).toBe(2);
  });
  it("a chosen part is open at the edge of the strip, and a market without a figure is in none", () => {
    expect(inMove(4_000, [10, 100])).toBe(true); expect(inMove(9, [10, 100])).toBe(false); expect(inMove(30, [10, 25])).toBe(false); expect(inMove(null, [-100, 100])).toBe(false); expect(inMove(null, null)).toBe(true);
  });
  it("is pulled over, moved by key with the focus staying, and shows all again after a press", () => {
    const seen: (MoveRange | null)[] = [], moves = Array.from({ length: 40 }, (_, i) => i - 20);
    const Host = () => { const [r, set] = useState<MoveRange | null>(null); return <MoveStrip testid="m" moves={moves} range={r} onRange={(x) => { seen.push(x); set(x); }} />; };
    render(<Host />); const area = screen.getByTestId("m-area"); wide(area, 1_000);
    fireEvent.pointerDown(area, at(500)); fireEvent.pointerMove(area, at(750)); fireEvent.pointerUp(area, at(750)); expect(seen.at(-1)![0]).toBe(0); expect(seen.at(-1)![1]).toBeCloseTo(moveOf(0.75), 0);
    const to = screen.getByLabelText("Moves up to"); to.focus(); fireEvent.keyDown(to, { key: "ArrowLeft" }); expect(document.activeElement).toBe(screen.getByLabelText("Moves up to")); expect(seen.at(-1)![1]).toBeLessThan(moveOf(0.75));
    fireEvent.pointerDown(area, at(300)); fireEvent.pointerUp(area, at(300)); expect(seen.at(-1)).toBeNull();
  });
  it("is not there for a handful", () => { const { container } = render(<MoveStrip moves={[1, 2, 3, null]} range={null} onRange={() => {}} />); expect(container.innerHTML).toBe(""); });
});
