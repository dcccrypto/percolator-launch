/** The list's first rows: drawn by the server's HTML, filled by the <head> script from the page file, before the list's own code. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";
import { bootScript } from "@/lib/engine/snapshot";
import { EarlyRows, EARLY_ROWS } from "@/components/lean/app/markets/EarlyRows";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__; window.history.pushState({}, "", "/"); });

const run = (file: unknown) => {
  const { rows: list, home, ...whole } = file as { rows: unknown; home?: unknown; v: number; at: number; entries: object };
  const get = vi.fn(async (u: string) => new Response(JSON.stringify(u.endsWith("?rows=1") ? { v: 1, at: whole.at, rows: list, ...(home ? { home } : {}) } : whole), { status: 200 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  return get;
};
const rows = [{ k: "AaA", n: "SOL", p: "$1.50", c: "+2.10%" }, { k: "BbB", n: "<b>X</b>", p: "$0.02", c: "-1.00%" }, { k: "CcC", n: "NEW", p: "$3" }];
const all = (c: HTMLElement) => [...c.querySelectorAll<HTMLAnchorElement>("[data-early-row]")];

describe("early rows", () => {
  it.each(["/", "/markets"])("on %s: name, price and change from the page file, each row leads to its market, spare rows go", async (path) => {
    window.history.pushState({}, "", path);
    const { container } = render(<EarlyRows />);
    expect(all(container)).toHaveLength(EARLY_ROWS);
    run({ v: 1, at: Date.now(), entries: {}, rows });
    await waitFor(() => expect(all(container)[0]!.textContent).toBe("SOL$1.50+2.10%"));
    const [a, b, c, d] = all(container);
    expect(a!.getAttribute("href")).toBe("/trade/AaA");
    expect(a!.querySelector('[data-early="c"]')!.getAttribute("data-dir")).toBe("up");
    expect(b!.textContent).toBe("<b>X</b>$0.02-1.00%"); // text, never markup
    expect(b!.querySelector('[data-early="c"]')!.getAttribute("data-dir")).toBe("down");
    expect(c!.textContent).toBe("NEW$3"); // no change known: nothing, not a zero
    expect(d!.style.display).toBe("none");
    // the words for the time before stand beside the rows and go with the first painted one
    const said = container.querySelector('[data-testid="lean-early-words"]')!; expect(said.textContent).toBe("The markets are loading."); expect(a!.hasAttribute("data-painted") && a!.parentElement === said.parentElement).toBe(true); expect(said.className).toContain("[[data-painted]~&]:hidden");
  });
  it("the rows are asked for in their own small file, on the start page and the list only", () => {
    const urls = (path: string) => { window.history.pushState({}, "", path); return run({ v: 1, at: Date.now(), entries: {}, rows }).mock.calls.map((c) => c[0]); };
    expect(urls("/markets")).toContain("/api/lean/snapshot?rows=1");
    expect(urls("/portfolio")).not.toContain("/api/lean/snapshot?rows=1");
  });
  it("the start page takes its own rows: it shows every market", async () => {
    const { container } = render(<EarlyRows />);
    run({ v: 1, at: Date.now(), entries: {}, rows, home: [{ k: "HhH", n: "HOME", p: "$9" }] });
    await waitFor(() => expect(all(container)[0]!.getAttribute("href")).toBe("/trade/HhH"));
  });
  it("a file older than a page accepts writes nothing", async () => {
    window.history.pushState({}, "", "/markets");
    const { container } = render(<EarlyRows />);
    run({ v: 1, at: Date.now() - 7 * 24 * 3_600_000, entries: {}, rows });
    await new Promise((r) => setTimeout(r, 80));
    expect(all(container).every((a) => a.textContent === "" && !a.hasAttribute("data-painted") && !a.hasAttribute("href"))).toBe(true);
  });
  it("rows drawn after the file has arrived are filled as they appear", async () => {
    run({ v: 1, at: Date.now(), entries: {}, rows });
    await waitFor(() => expect((window as unknown as { __LEAN_BOOT__: { list?: unknown } }).__LEAN_BOOT__.list).toBeTruthy());
    const { container } = render(<EarlyRows />);
    expect(all(container)[0]!.textContent).toBe("SOL$1.50+2.10%");
  });
});
