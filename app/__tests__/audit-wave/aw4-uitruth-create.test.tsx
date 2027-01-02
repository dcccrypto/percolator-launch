// @vitest-environment happy-dom
/** aw4-uitruth-0126, findings 02, 03 and 05 on the launch page, turned round: red on 1131ce911 */
import { useState } from "react";
import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
const up = vi.hoisted(() => ({ live: true }));
vi.mock("@/hooks/lean/addons/useProgramRules", () => ({ useProgramRules: () => ({ lock: up.live, newShares: up.live, again: () => {} }) }));
import { Dial, stepFrom } from "@/components/lean/addons/Dial";
import { LaunchRisk, LaunchSettings, LEVERAGE_STOPS, LIQUIDITY_STOPS, SPREAD_STOPS } from "@/components/lean/addons/LaunchSettings";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const split = { protocolBps: 2_000n, bufferBps: 1_200n, liquidityBps: 0n, bufDelay: 100n, bufCooldown: 100n } as never, terms = { spreadBps: 100, oiCapUsd: 1_000_000 } as never;
function open() {
  let now!: { spread: number; lev: bigint | undefined };
  const Page = () => {
    const [lp, setLp] = useState("1000"), [buf, setBuf] = useState("200"), [spread, setSpread] = useState(100), [lev, setLev] = useState<bigint | undefined>(undefined); now = { spread, lev };
    return <LaunchSettings terms={terms} depthUsd={50_000_000} lp={lp} setLp={setLp} buf={buf} setBuf={setBuf} spreadBps={spread} setSpread={setSpread} maxLevX100={lev} setMaxLev={setLev} split={split} busy={false} />;
  };
  render(<Page />); return () => now;
}
/** not inside a shut <details>, not hidden */
const visible = (el: Element): boolean => { for (let e: Element | null = el; e; e = e.parentElement) if ((e.tagName === "DETAILS" && !(e as HTMLDetailsElement).open) || (e as HTMLElement).hidden) return false; return true; };

it("02: the earnings say what they count, beside the number", () => {
  open(); (screen.getByTestId("launch-know") as HTMLDetailsElement).open = true; // the tile is under "Details": opened, its own words count
  const plain = [...screen.getByTestId("launch-earn").querySelectorAll("dd")].filter(visible).map((d) => d.textContent).join(" | ");
  expect(plain).toContain("per $1,000 traders open");
});

describe("03: what stands between a creator and a loss is on the page without a press", () => {
  it("before the update: one small position keeps the liquidity in, for every token", () => { up.live = false; onTestFinished(() => { up.live = true; }); render(<LaunchRisk locks={false} />); const p = screen.getByTestId("launch-risk"); expect(visible(p)).toBe(true); expect(p.textContent).toContain("One open position, however small, keeps it locked in."); expect(screen.queryByTestId("launch-wild")).toBeNull(); });
  it("with the update: the money comes out 7 days after a notice, for every token", () => { render(<LaunchRisk />); const p = screen.getByTestId("launch-risk"); expect(visible(p)).toBe(true); expect(p.textContent).toBe("Traders can win all of your vault. You can take your money out 7 days after you press Give notice on your market's page, once nobody holds a position."); });
  it("the losses in the tests, for a young or wild one", () => { render(<LaunchRisk wild />); const p = screen.getByTestId("launch-wild"); expect(visible(p)).toBe(true); expect(p.textContent).toBe("In 2 of 5 tests the creator lost money."); expect((screen.getByTestId("launch-know") as HTMLDetailsElement).open).toBe(false); });
});

describe("05: keys and boxes", () => {
  it("less never gives more and more never gives less, wherever the typed value lies", () => {
    for (const stops of [LIQUIDITY_STOPS, SPREAD_STOPS, LEVERAGE_STOPS]) for (const v of [0, 1, 2.5, 50, 99.99, 100, 130, 1_234, 99_999, 100_000, 200_000]) for (const by of [1, 3]) { expect(stepFrom(stops, v, -by)).toBeLessThanOrEqual(v); expect(stepFrom(stops, v, by)).toBeGreaterThanOrEqual(v); }
  });
  it("the keys leave a typed value beyond an end alone", () => {
    const change = vi.fn(), dial = (v: number) => { cleanup(); render(<Dial testid="d" label="Liquidity" stops={LIQUIDITY_STOPS} value={v} onChange={change} say={(x) => `${x}`}>{v}</Dial>); return (key: string) => fireEvent.keyDown(screen.getByTestId("d-knob"), { key }); };
    let press = dial(50); for (const k of ["ArrowDown", "ArrowLeft", "PageDown", "Home"]) press(k); press = dial(200_000); for (const k of ["ArrowUp", "ArrowRight", "PageUp", "End"]) press(k); expect(change).not.toHaveBeenCalled();
  });
  it("whatever number is typed, the spread and leverage boxes show the value that is sent", () => {
    const now = open(), s = screen.getByTestId("launch-spread") as HTMLInputElement, l = screen.getByTestId("launch-maxlev") as HTMLInputElement; fireEvent.focus(s);
    for (const t of ["1.2", "0.5", "1.", "1.5", "2", "2.4", "50", "0"]) { fireEvent.change(s, { target: { value: t } }); expect(parseFloat(s.value) * 100, t).toBe(now().spread); }
    fireEvent.change(s, { target: { value: "" } }); expect(s.value).toBe(""); fireEvent.blur(s); expect(parseFloat(s.value) * 100).toBe(now().spread);
    for (const t of ["2.5", "3", "10", "4.4", "1"]) { fireEvent.change(l, { target: { value: t } }); expect(parseFloat(l.value) * 100, t).toBe(Number(now().lev ?? 500n)); }
  });
});
