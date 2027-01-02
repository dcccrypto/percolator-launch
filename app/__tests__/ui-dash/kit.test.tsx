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
  it("only a button as wide as its place cuts a label that is too long, at work and at rest; Withdraw beside a box keeps all its letters", () => {
    const name = "Launch SUPERLONGTOKENNAMETHATNEVERENDS", words = () => { const c = screen.getByTestId("long").querySelector(".grid > span")!; return { cell: c.className.split(/\s+/), text: c.lastElementChild!.className.split(/\s+/) }; };
    const { rerender } = render(<BusyButton data-testid="long" fullWidth>{name}</BusyButton>);
    expect(words().cell).toEqual(expect.arrayContaining(["min-w-0", "max-w-full"])); expect(words().text).toContain("truncate");
    rerender(<BusyButton data-testid="long" fullWidth busy>{name}</BusyButton>); expect(words().cell).toContain("invisible"); expect(words().text).toContain("truncate");
    rerender(<BusyButton data-testid="long">Withdraw</BusyButton>); expect(words().text).not.toContain("truncate"); expect(screen.getByTestId("long").className).toContain("shrink-0");
    rerender(<BusyButton data-testid="long" busy busyLabel="Withdrawing">Withdraw</BusyButton>); expect(words().text).not.toContain("truncate"); expect(screen.getByTestId("long").querySelector(".sr-only")!.textContent).toBe("Withdrawing");
  });
  it("the box of a ? stands over everything and never runs past the window: on the side with more room, and scrolling inside where neither is enough", () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 20, right: 276, width: 256, height: bottom - top, x: 20, y: top, toJSON: () => ({}) }) as DOMRect;
    let at = 600; const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return this.getAttribute("role") === "note" ? rect(at + 20, at + 460) : rect(at, at + 16); });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    render(<Help label="fees" testid="q">Many words.</Help>); const q = screen.getByTestId("q"), words = screen.getByRole("note", { hidden: true }), open = () => fireEvent.click(q);
    open(); expect(words.style.top).toBe("154px"); expect(words.style.maxHeight).toBe(""); expect(words.className).toContain("overflow-y-auto"); open(); // over the mark at 600: 154 to 594
    at = 400; open(); expect(words.style.top).toBe("422px"); expect(words.style.maxHeight).toBe("414px"); open(); // neither side is enough: 422 to 836 of 844
    at = 100; open(); expect(words.style.top).toBe("122px"); expect(words.style.maxHeight).toBe(""); // it fits under it
    spy.mockRestore();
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
