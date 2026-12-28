// @vitest-environment happy-dom
/** The kit (components/lean/kit): one place decides the digits of a figure; a button says why it is off; what lies over the page closes one at a time; an order speaks in one toast. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Button, DataTable, Dialog, Field, Figure, Menu, PoolMeter, SearchField, Segmented, Sheet, Slider, Tabs, Toaster, amountText, leverText, moneyText, orderToast, percentText, poolParts, pricePlain, priceText, say, sortRows, type Column } from "@/components/lean/kit";
import { __clearToastsForTest, besideDialog } from "@/components/lean/kit/toast";

afterEach(() => { cleanup(); act(() => __clearToastsForTest()); vi.useRealTimers(); });

describe("figures", () => {
  it("a price has the digits that tell two of them apart, and always the same number of them", () => {
    expect([98_123.456, 1000, 795.78, 100, 12.3456, 1.39, 1.3904, 0.1162, 0.0685, 0.002573, 0.0004567, 0.00005835, 0.00000401].map((v) => priceText(v))).toEqual(["98,123.46", "1,000.00", "795.78", "100.00", "12.346", "1.3900", "1.3904", "0.1162", "0.06850", "0.002573", "0.0004567", "0.0₄5835", "0.0₅4010"]);
    expect([null, undefined, 0, -1, NaN, Infinity].map((v) => priceText(v))).toEqual(["–", "–", "–", "–", "–", "–"]);
    expect(priceText(1.5, { unit: true })).toBe("$1.5000"); expect(pricePlain(0.00005835)).toBe("0.00005835");
  });
  it("whole dollars stay whole at nothing", () => { expect([0, 0n, 39_400_000n, 1234.5].map((v) => moneyText(v, { whole: true }))).toEqual(["$0", "$0", "$39", "$1,235"]); });
  it("a price at the edge of two sizes does not grow a digit", () => { expect([0.99999, 9.99999, 99.99999, 0.099999].map((v) => priceText(v))).toEqual(["1.0000", "10.000", "100.00", "0.1000"]); });
  it("money has cents, a sign only when it moved, and is never cut in a way that adds a cent", () => {
    expect([2_397_080_000n, 1_999_999n, -2_660_000n, 0n].map((v) => moneyText(v))).toEqual(["$2,397.08", "$1.99", "-$2.66", "$0.00"]);
    expect([2_660_000n, -2_660_000n, -9_999n, 9_999n, 0n].map((v) => moneyText(v, { signed: true }))).toEqual(["+$2.66", "-$2.66", "$0.00", "$0.00", "$0.00"]);
    expect([900n, 0.001].map((v) => moneyText(v))).toEqual(["<$0.01", "<$0.01"]);
    expect([776_712, 8_100_000, 999.5, 1000, 999_960, 2.4e9].map((v) => moneyText(v, { short: true }))).toEqual(["$776.7K", "$8.1M", "$999.50", "$1K", "$1M", "$2.4B"]);
    expect([1_002_400_000n, 400_000n, -400_000n].map((v) => moneyText(v, { whole: true }))).toEqual(["$1,002", "$0", "$0"]);
    expect([null, undefined, NaN].map((v) => moneyText(v))).toEqual(["–", "–", "–"]);
  });
  it("per cent, leverage, tokens", () => {
    expect([percentText(5.81, { signed: true }), percentText(-0.001, { signed: true }), percentText(0.0104, { signed: true, dp: 4 }), percentText(12345.6), percentText(null)]).toEqual(["+5.81%", "0.00%", "+0.0104%", "12,346%", "–"]);
    expect([leverText(1.4), leverText(2), leverText(null)]).toEqual(["1.4×", "2×", "–"]);
    expect([100.1, 12_345.6, 0.5, 0.012345, 0.00001, 0].map((v) => amountText(v))).toEqual(["100.1", "12,346", "0.5", "0.01235", "<0.0001", "0"]); expect(amountText(12_345_678, { short: true })).toBe("12.3M");
  });
  it("a figure on its way is a bar, one not known a dash; colour stands with its sign and not without", () => {
    render(<><Figure testid="w" kind="price" v={undefined} /><Figure testid="n" kind="money" v={null} signed /><Figure testid="u" kind="change" v={1} /><Figure testid="z" kind="change" v={0} /><Figure testid="h" kind="money" v={5_000_000n} /><Figure testid="s" kind="price" v={0.00005835} /></>);
    const g = (k: string) => screen.getByTestId(k);
    expect(g("w").getAttribute("aria-label")).toBe("Loading"); expect(g("n").textContent).toBe("–"); expect(g("u").className).toContain("text-long"); expect(g("z").className).not.toMatch(/text-(long|short)/); expect(g("h").className).not.toMatch(/text-(long|short)/);
    expect(g("s").getAttribute("aria-label")).toBe("0.00005835");
  });
});

describe("pieces", () => {
  it("a button that is off says why in itself and cannot be pressed", () => {
    const f = vi.fn(); render(<Button kind="long" why="Enter an amount" onClick={f}>Long RAY</Button>);
    const b = screen.getByRole("button") as HTMLButtonElement; fireEvent.click(b); expect(b.disabled).toBe(true); expect(b.textContent).toBe("Enter an amount"); expect(f).not.toHaveBeenCalled();
  });
  it("an amount box shows what it is given, hands on every letter as typed, and is closed with its buttons while locked", () => {
    const typed: string[] = [], max = vi.fn(), unit = vi.fn(), box = (locked: boolean) => <Field label="Amount" value="1." onChange={(t) => typed.push(t)} readOnly={locked} onMax={max} unit="USDC" onUnit={unit} unitLabel="Change the unit" testid="a" />;
    const r = render(box(false)), a = screen.getByTestId("a") as HTMLInputElement; expect([a.value, a.readOnly]).toEqual(["1.", false]);
    fireEvent.change(a, { target: { value: "1,x" } }); expect(typed).toEqual(["1,x"]); expect(a.value).toBe("1.");
    r.rerender(box(true)); expect(a.readOnly).toBe(true); fireEvent.click(screen.getByText("Max")); fireEvent.click(screen.getByLabelText("Change the unit")); expect([max, unit].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });
  it("a box hands on what is typed as it is, Enter does not send the form, an error is tied to it", () => {
    const f = vi.fn(), send = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    render(<form onSubmit={send}><Field label="You put in" value="1" onChange={f} error="Too much" testid="a" /></form>);
    const i = screen.getByLabelText("You put in"); fireEvent.change(i, { target: { value: "1,5x" } }); expect(f).toHaveBeenCalledWith("1,5x");
    expect(fireEvent.keyDown(i, { key: "Enter" })).toBe(false); expect(i.getAttribute("aria-invalid")).toBe("true"); expect(document.getElementById(i.getAttribute("aria-describedby")!)!.textContent).toBe("Too much");
  });
  it("arrows walk a row of choices and choose", () => {
    const f = vi.fn(), g = vi.fn(); render(<><Segmented label="Side" value="long" onChange={f} options={[{ id: "long", label: "Long" }, { id: "short", label: "Short" }]} /><Tabs label="T" value="a" onChange={g} tabs={[{ id: "a", label: "A" }, { id: "b", label: "B", disabled: true }, { id: "c", label: "C" }]} /></>);
    screen.getByRole("radio", { name: "Long" }).focus(); fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" }); expect(f).toHaveBeenCalledWith("short");
    screen.getByRole("tab", { name: "A" }).focus(); fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" }); expect(g).toHaveBeenCalledWith("c");
  });
  it("a slider does not go past the room there is, though its line shows the limit of the market", () => {
    const f = vi.fn(); render(<Slider label="Leverage" min={1} max={5} room={2} value={1} onChange={f} />);
    const s = screen.getByLabelText("Leverage") as HTMLInputElement; expect(s.max).toBe("5"); fireEvent.change(s, { target: { value: "4" } }); expect(f).toHaveBeenLastCalledWith(2);
  });
  it("the key / goes to the search, not while somebody types", () => {
    render(<><SearchField label="Search markets" hotkey value="" onChange={() => {}} /><input data-testid="o" /></>); const s = screen.getByLabelText("Search markets"); s.getClientRects = () => [{}] as unknown as DOMRectList;
    fireEvent.keyDown(screen.getByTestId("o"), { key: "/" }); expect(document.activeElement).not.toBe(s); fireEvent.keyDown(document.body, { key: "/" }); expect(document.activeElement).toBe(s);
  });
  interface R { n: string; v: number | null }
  const rows: R[] = [{ n: "a", v: 2 }, { n: "b", v: null }, { n: "c", v: 10 }], cols: Column<R>[] = [{ id: "n", label: "Name", cell: (r) => r.n }, { id: "v", label: "Volume", sort: (r) => r.v, cell: (r) => r.v ?? "–", testid: "sort" }];
  it("a table sorts high, low, and back to its own order; the unknown stays last", () => {
    render(<DataTable label="T" rows={rows} columns={cols} rowKey={(r) => r.n} rowTestid="row" href={(r) => `/x/${r.n}`} />);
    const names = () => screen.getAllByTestId("row").map((r) => r.textContent![0]).join("");
    expect(names()).toBe("abc"); fireEvent.click(screen.getByTestId("sort")); expect(names()).toBe("cab"); expect(screen.getAllByRole("columnheader")[1].getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(screen.getByTestId("sort")); expect(names()).toBe("acb"); fireEvent.click(screen.getByTestId("sort")); expect(names()).toBe("abc"); expect(screen.getAllByRole("link")).toHaveLength(3);
    expect(sortRows(rows, cols, { id: "v", down: true }).map((r) => r.n)).toEqual(["c", "a", "b"]); expect(rows.map((r) => r.n)).toEqual(["a", "b", "c"]);
  });
  it("the last column in sight keeps the page's margin, also where the ones after it are hidden", () => {
    const wide = [{ id: "n", label: "N" }, { id: "v", label: "V" }, { id: "f", label: "F", from: "lg" as const }, { id: "o", label: "O", from: "xl" as const }].map((c) => ({ ...c, cell: () => c.id }));
    render(<DataTable label="T" rows={[{ n: "a" }]} columns={wide} rowKey={(r) => r.n} />);
    for (const cells of [screen.getAllByRole("columnheader"), screen.getAllByRole("cell")]) expect(cells.map((c) => /\S*md:pr-4/.exec(c.className.replace(/md:last:pr-4/g, ""))?.[0] ?? "")).toEqual(["", "max-lg:md:pr-4", "max-xl:md:pr-4", ""]);
  });
  it("a line above a row crosses the whole table, and hears when the reader has sorted", () => {
    render(<DataTable label="T" rows={rows} columns={cols} rowKey={(r) => r.n} before={(r, _i, sorted) => (r.n === "c" && !sorted ? "Launched by users" : null)} />);
    const all = () => screen.getAllByRole("row").slice(1).map((r) => r.textContent![0]).join("");
    expect(all()).toBe("abLc"); expect(screen.getByText("Launched by users").getAttribute("colspan")).toBe("2"); fireEvent.click(screen.getByTestId("sort")); expect(all()).toBe("cab"); expect(screen.queryByText("Launched by users")).toBeNull();
  });
  it("the pool meter: parts add up, a tiny one can be seen, unknown is a dash and no bar", () => {
    // zero is in the middle and both halves have one measure: here the short side has half as much
    const p = poolParts({ longUsed: 1n, longRoom: 1_000_000_000n, shortRoom: 500_000_000n, shortUsed: 0n })!; expect(p.long[0]).toBeGreaterThan(1.5); expect(p.long[0] + p.long[1] + p.long[2]).toBeCloseTo(100); expect(p.short).toEqual([0, 0, expect.closeTo(50, 1)]);
    // the order being typed takes its place from the room, and never more than there is
    const o = poolParts({ longUsed: 200n, longRoom: 800n, shortRoom: 1_000n, shortUsed: 0n }, { long: true, size: 300n })!; expect(o.long).toEqual([20, 30, 50]); expect(o.short).toEqual([0, 0, 100]);
    expect(poolParts({ longUsed: 200n, longRoom: 800n, shortRoom: 1_000n, shortUsed: 0n }, { long: true, size: 9_000n })!.long).toEqual([20, 80, 0]);
    expect(poolParts({ longUsed: null, longRoom: 1n, shortRoom: 1n, shortUsed: 1n })).toBeNull(); expect(poolParts({ longUsed: 0n, longRoom: 0n, shortRoom: 0n, shortUsed: 0n })).toBeNull();
    render(<PoolMeter testid="m" pool={null} longUsed={null} longRoom={null} shortUsed={0n} shortRoom={0n} />); expect(screen.getByTestId("m").textContent).toBe("Vault–Long room –Short room full");
  });
});

describe("a toast while a dialog is open", () => {
  it("covers nothing of it: beside it, left of a sheet at the edge, at the top where both have no room", () => {
    expect(besideDialog({ left: 500, right: 940 }, 1440)).toEqual({ right: 8 }); expect(besideDialog({ left: 1060, right: 1440 }, 1440)).toEqual({ right: 388 });
    expect(besideDialog({ left: 292, right: 732 }, 1024)).toMatchObject({ right: 8, bottom: "auto" });
  });
});

describe("an amount that cannot go", () => {
  it("is marked without a line of its own, so nothing moves", () => {
    render(<Field label="You put in" testid="f" errorTestid="e" value="9" invalid onChange={() => {}} />); expect(screen.getByTestId("f").getAttribute("aria-invalid")).toBe("true"); expect(screen.queryByTestId("e")).toBeNull();
  });
});

describe("a side that can do nothing now", () => {
  it("is grey when it is chosen, and can still be left", () => {
    const go = vi.fn(); render(<Segmented label="Side" value="long" onChange={go} options={[{ id: "long", label: "Long", tone: "long", dull: true, testid: "l" }, { id: "short", label: "Short", tone: "short", testid: "s" }]} />);
    expect(screen.getByTestId("l").className).not.toContain("bg-long"); expect(screen.getByTestId("l").getAttribute("aria-checked")).toBe("true"); fireEvent.click(screen.getByTestId("s")); expect(go).toHaveBeenCalledWith("short");
  });
});

describe("over the page", () => {
  it("Escape closes the top one only; one that must not be shut stays", () => {
    const a = vi.fn(), b = vi.fn(), { rerender } = render(<><Sheet open title="A" onClose={a}>x</Sheet><Dialog open title="B" onClose={b}>y</Dialog></>);
    fireEvent.keyDown(document, { key: "Escape" }); expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
    rerender(<><Sheet open title="A" onClose={a}>x</Sheet><Dialog open={false} title="B" onClose={b}>y</Dialog></>); fireEvent.keyDown(document, { key: "Escape" }); expect(a).toHaveBeenCalledTimes(1);
    rerender(<Sheet open closable={false} title="A" onClose={a}>x</Sheet>); fireEvent.keyDown(document, { key: "Escape" }); expect(a).toHaveBeenCalledTimes(1);
  });
  it("a kept sheet keeps what is in it while it is shut", () => { render(<Sheet open={false} keep title="A" onClose={() => {}}><input data-testid="in" /></Sheet>); expect(screen.getByTestId("in").closest("[hidden]")).toBeTruthy(); });
  it("a menu opens, and Escape gives the keyboard back to its button", () => {
    render(<Menu label="More" button={({ props }) => <Button {...props}>More</Button>}><a href="#x">Docs</a></Menu>); const b = screen.getByRole("button"); expect(screen.queryByText("Docs")).toBeNull(); fireEvent.click(b); expect(b.getAttribute("aria-expanded")).toBe("true"); expect(screen.getByText("Docs")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByText("Docs")).toBeNull(); expect(document.activeElement).toBe(b);
  });
  it("an order speaks in one toast from its first step to its last, and leaves; a failure stays and says whether money moved", () => {
    vi.useFakeTimers(); render(<Toaster link={(t) => `https://x/${t}`} />); let t!: ReturnType<typeof orderToast>;
    act(() => { t = orderToast("Long RAY"); }); expect(screen.getByTestId("order-toast").textContent).toContain("Approve in your wallet");
    act(() => t.sent("sig")); act(() => t.done("Filled at 1.4156 in 1.3 s")); expect(screen.getAllByTestId("order-toast")).toHaveLength(1); expect(screen.getByRole("link").getAttribute("href")).toBe("https://x/sig");
    act(() => { vi.advanceTimersByTime(6_100); }); expect(screen.queryByTestId("order-toast")).toBeNull();
    act(() => { orderToast("Short RAY").fail("The price moved.", { moved: false }); }); act(() => { vi.advanceTimersByTime(60_000); }); expect(screen.getByRole("alert").textContent).toContain("No money moved.");
    act(() => { orderToast("Long ZEC").fail("No answer.", { moved: null }); }); // the refusal in which nothing moved is over with the next press
    expect(screen.getAllByRole("alert").map((x) => x.textContent)).toEqual([expect.stringContaining("It may still go through")]); act(() => { orderToast("Long ZEC"); }); expect(screen.getByRole("alert").textContent).toContain("It may still go through");
  });
  it("on a phone it stands at the top, and stays there when a sheet opens and shuts", () => {
    vi.useFakeTimers(); vi.stubGlobal("innerWidth", 390); vi.stubGlobal("innerHeight", 844);
    render(<Toaster />); const at = () => screen.getByTestId("toaster").getAttribute("style") ?? "";
    act(() => { orderToast("Long RAY"); }); expect(at()).toBe(""); expect(screen.getByTestId("toaster").className).toContain("max-md:top-[calc(env(safe-area-inset-top)+4px)]");
    const sheet = document.createElement("div"); sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); document.body.append(sheet);
    act(() => { vi.advanceTimersByTime(300); }); expect(at()).toBe("");
    sheet.remove(); act(() => { vi.advanceTimersByTime(300); }); expect(at()).toBe(""); vi.unstubAllGlobals();
  });
  it("one that was shut by hand comes back only with its last word", () => {
    render(<Toaster />); let t!: ReturnType<typeof orderToast>; act(() => { t = orderToast("Long RAY"); }); fireEvent.click(screen.getByLabelText("Dismiss")); act(() => t.sent()); expect(screen.queryByTestId("order-toast")).toBeNull(); act(() => t.fail("Refused.", { moved: false })); expect(screen.getByTestId("order-toast")).toBeTruthy();
    act(() => say("Address copied")); expect(screen.getAllByTestId("order-toast")).toHaveLength(2);
  });
});
