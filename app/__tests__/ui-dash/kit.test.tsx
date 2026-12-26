// @vitest-environment happy-dom
/** The shared parts of the Lean pages (components/lean/app/kit.tsx): unknown is a dash, colour follows the sign, a working button keeps its label, a "?" opens and shuts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AddressLine, Amount, BusyButton, Help, MarketLabel, Side, StatTile } from "@/components/lean/app/kit";

afterEach(cleanup);
const color = (id: string) => screen.getByTestId(id).style.color;

describe("kit", () => {
  it("an amount: the sign and the colour go together, less than a cent has neither, unknown is a dash and never zero", () => {
    render(<><Amount testid="up" v={2_660_000n} /><Amount testid="down" v={-2_660_000n} /><Amount testid="dust" v={-9_000n} /><Amount testid="none" v={null} /><Amount testid="held" v={5_000_000n} plain /></>);
    expect(["up", "down", "dust", "none", "held"].map((k) => screen.getByTestId(k).textContent)).toEqual(["+$2.66", "-$2.66", "$0.00", "–", "$5.00"]);
    expect([color("up"), color("down"), color("dust"), color("none"), color("held")]).toEqual(["var(--long)", "var(--short)", "", "", ""]);
  });
  it("a figure on its way says Loading, one that is not known is a dash", () => {
    render(<><StatTile label="Total" testid="wait" value={undefined} /><StatTile label="Free" testid="unknown" value={null} /></>);
    expect(screen.getByTestId("wait").getAttribute("aria-label")).toBe("Loading"); expect(screen.getByTestId("wait").textContent).toBe("");
    expect(screen.getByTestId("unknown").textContent).toBe("–");
  });
  it("a working button cannot be pressed, keeps its label (and so its width) and says what it does", () => {
    const press = vi.fn(), { rerender } = render(<BusyButton onClick={press} data-testid="b">Close position</BusyButton>);
    fireEvent.click(screen.getByTestId("b")); expect(press).toHaveBeenCalledTimes(1);
    rerender(<BusyButton onClick={press} data-testid="b" busy busyText="Approve">Close position</BusyButton>);
    const b = screen.getByTestId("b") as HTMLButtonElement; fireEvent.click(b);
    expect(press).toHaveBeenCalledTimes(1); expect(b.disabled).toBe(true); expect(b.getAttribute("aria-busy")).toBe("true"); expect(b.textContent).toContain("Close position"); expect(b.textContent).toContain("Approve");
  });
  it("the words behind a ? are shut, open on a press, and shut again on Escape and on a press outside", () => {
    render(<><Help label="health" testid="q">At 100% it can be liquidated.</Help><p data-testid="out">x</p></>);
    const q = screen.getByTestId("q"), words = screen.getByRole("note", { hidden: true });
    expect(words.hidden).toBe(true); fireEvent.click(q); expect(words.hidden).toBe(false); expect(q.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" }); expect(words.hidden).toBe(true);
    fireEvent.click(q); fireEvent.pointerDown(screen.getByTestId("out")); expect(words.hidden).toBe(true);
  });
  it("only where it is asked for a label longer than its button is cut, at work and at rest; Withdraw beside a box keeps all its letters", () => {
    const name = "Launch SUPERLONGTOKENNAMETHATNEVERENDS", cell = () => screen.getByTestId("long").querySelector(".grid > span")!.className.split(/\s+/);
    const { rerender } = render(<BusyButton data-testid="long" clip>{name}</BusyButton>);
    for (const c of ["min-w-0", "max-w-full", "truncate"]) expect(cell()).toContain(c);
    rerender(<BusyButton data-testid="long" clip busy>{name}</BusyButton>); for (const c of ["min-w-0", "truncate", "invisible"]) expect(cell()).toContain(c);
    rerender(<BusyButton data-testid="long">Withdraw</BusyButton>); expect(cell()).toEqual([""]); rerender(<BusyButton data-testid="long" busy>Withdraw</BusyButton>); expect(cell()).toEqual(["invisible"]);
  });
  it("on a phone the box of a ? ends above the bottom bar: it hangs on the side with more room and scrolls inside", () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 20, right: 276, width: 256, height: bottom - top, x: 20, y: top, toJSON: () => ({}) }) as DOMRect;
    const bar = document.body.appendChild(document.createElement("nav")); bar.setAttribute("aria-label", "Bottom tab bar"); Object.defineProperty(bar, "offsetHeight", { value: 56 });
    let at = 600; const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return this.getAttribute("role") === "note" ? rect(at + 20, at + 460) : rect(at, at + 16); });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    render(<Help label="fees" testid="q">Many words.</Help>); const q = screen.getByTestId("q"), words = screen.getByRole("note", { hidden: true }), open = () => fireEvent.click(q);
    open(); expect(words.className).toContain("bottom-6"); expect(words.style.maxHeight).toBe("528px"); expect(words.style.overflowY).toBe("auto"); open();
    at = 400; open(); expect(words.className).toContain("top-6"); expect(words.style.maxHeight).toBe("360px"); open();
    at = 100; open(); expect(words.className).toContain("top-6"); expect(words.style.maxHeight).toBe(""); // it fits: as before
    spy.mockRestore(); bar.remove();
  });
  it("a market is a picture and a name; a very long name is cut and whole in its title", () => {
    const name = "AVERYLONGTOKENNAMETHATNEVERENDS · 28Eu";
    render(<MarketLabel it={{ label: "x" }} name={name} href="/trade/x" testid="m" side={<Side side="short" lever="1.4x" testid="s" />} />);
    expect(screen.getByTestId("m").className).toContain("truncate"); expect(screen.getByTestId("m").getAttribute("title")).toBe(name); expect(screen.getByTestId("m").getAttribute("href")).toBe("/trade/x");
    expect(screen.getByTestId("s").textContent).toBe("short1.4x"); expect(screen.getByTestId("token-img")).toBeTruthy();
  });
  it("an address is short, whole for a screen reader, and copied whole", () => {
    const writeText = vi.fn(async () => {}); Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const a = "HBCcoJrZ6fn5mx6WMF6vB9HNoqyPnjG1Jto9LYAtU8TE"; render(<AddressLine address={a} testid="a" />);
    expect(screen.getByTestId("a").textContent).toContain("HBCc…U8TE"); fireEvent.click(screen.getByTestId("a")); expect(writeText).toHaveBeenCalledWith(a);
    cleanup(); render(<AddressLine bare address={a} label="address" testid="b" />); expect(screen.getByTestId("b").textContent).toBe("address ⧉"); expect(screen.getByTestId("b").getAttribute("aria-label")).toContain(a);
  });
});
