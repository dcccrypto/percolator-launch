/** The trade page's frame says the market's name and price as soon as the page file is there, before the app has started: the <head> script writes them, React leaves them alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { bootScript, MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { earlySide, saidEarly, takeEarlyOpen } from "@/lib/engine/early-paint";
import { TradeFrame } from "@/components/lean/app/trade/TradeFrame";

const A = "EBvBpGpaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B = "9J2sSfqZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";
const file = (more = {}) => ({ v: 1, at: Date.now(), entries: {}, first: B, heads: { [A]: { n: "three", p: "$0.0012345" }, [B]: { n: "<b>BONK</b>", p: "" } }, ...more });
const run = async (path: string, answer: unknown) => {
  window.history.replaceState(null, "", path);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: answer !== null, json: async () => answer })));
  new Function(bootScript(undefined))();
};
/** the name and the price; the frame's other slots have their own tests below */
const said = () => [...document.querySelectorAll('[data-early="n"], [data-early="p"]')].map((e) => e.textContent);
beforeEach(() => { vi.useFakeTimers(); (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

describe("the first price", () => {
  it("is written into the server's HTML, also when that comes after the file, and hydrating keeps it with no complaint", async () => {
    await run(`/trade/${A}`, file());
    await vi.advanceTimersByTimeAsync(500);
    const box = document.createElement("div"); box.innerHTML = renderToString(<TradeFrame />); document.body.append(box);
    expect(said()).toEqual(["", ""]);
    await vi.advanceTimersByTimeAsync(60);
    expect(said()).toEqual(["three", "$0.0012345"]);
    expect(saidEarly()).toBeUndefined(); // an address in the URL says it all
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => { root = hydrateRoot(box, <TradeFrame />); });
    await act(async () => { root.render(<TradeFrame />); });
    expect(said()).toEqual(["three", "$0.0012345"]);
    expect(err).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
  it("a frame drawn anew says it at once; /trade says the market it opens on, as text", async () => {
    await run("/trade", file());
    await vi.advanceTimersByTimeAsync(10);
    const box = document.createElement("div"); document.body.append(box);
    const root = createRoot(box);
    act(() => root.render(<TradeFrame />));
    expect(said()).toEqual(["<b>BONK</b>", ""]);
    expect(box.querySelector("b")).toBeNull();
    expect(saidEarly()).toBe(B); // and the page opens on that one
    await vi.advanceTimersByTimeAsync(61_000);
    expect(saidEarly()).toBeUndefined();
    act(() => root.unmount());
  });
  it.each([
    ["an old file", `/trade/${A}`, () => file({ at: Date.now() - MAX_TOTAL_AGE_MS })],
    ["a file without prices", `/trade/${A}`, () => file({ heads: undefined })],
    ["a market the file does not know", "/trade/other", () => file()],
    ["a word every object has", "/trade/constructor", () => file()],
    ["another page", "/markets", () => file()],
    ["no file", `/trade/${A}`, () => null],
  ])("%s writes nothing", async (_n, path, answer) => {
    document.body.innerHTML = renderToString(<TradeFrame />);
    await run(path, answer());
    await vi.advanceTimersByTimeAsync(4_000);
    expect(said()).toEqual(["", ""]);
  });
});

describe("the small file of one market (?head=)", () => {
  const head = { k: A, n: "WIF", p: "", o: "$0.1138", q: "Closes only", l: "3×", c: "-4.20%", pts: "0.0,36.0 100.0,4.0" };
  const slot = (w: string) => document.querySelector(`[data-early="${w}"]`)!;
  const serve = async (path: string, small: unknown) => {
    window.history.replaceState(null, "", path);
    const get = vi.fn(async (u: string) => ({ ok: true, json: async () => (u.includes("?head=") ? small : null) }));
    vi.stubGlobal("fetch", get);
    new Function(bootScript(undefined))();
    document.body.innerHTML = renderToString(<TradeFrame />);
    await vi.advanceTimersByTimeAsync(200);
    return get;
  };
  it("draws name, the old price as old with its word, change, leverage and our line, without the page file", async () => {
    const get = await serve(`/trade/${A}`, { v: 1, at: Date.now(), head });
    expect(get.mock.calls.map((c) => c[0])).toContain(`/api/lean/snapshot?head=${A}`);
    expect(said()).toEqual(["WIF", "$0.1138"]);
    expect(slot("p").hasAttribute("data-old")).toBe(true);
    expect([slot("q").textContent, slot("c").textContent, slot("l").textContent]).toEqual(["Closes only", "-4.20%", "3×"]);
    expect(slot("c").getAttribute("data-dir")).toBe("down");
    expect(slot("line").getAttribute("points")).toBe(head.pts);
  });
  it("an answer about another market, or an old one, writes nothing", async () => {
    await serve("/trade/somethingElse", { v: 1, at: Date.now(), head });
    expect(said()).toEqual(["", ""]);
    document.body.innerHTML = ""; delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
    await serve(`/trade/${A}`, { v: 1, at: Date.now() - MAX_TOTAL_AGE_MS, head });
    expect(said()).toEqual(["", ""]);
  });
  it("a market nothing can be opened on offers neither side", async () => {
    await serve(`/trade/${A}`, { v: 1, at: Date.now(), head });
    expect([...document.querySelectorAll<HTMLButtonElement>("[data-early-side]")].every((e) => e.disabled)).toBe(true);
  });
  it("Long and Short answer at once, and the page takes the side over", async () => {
    await serve(`/trade/${A}`, { v: 1, at: Date.now(), head: { ...head, q: undefined, p: "$0.11", o: undefined } });
    expect(earlySide(`/trade/${A}`)).toBeUndefined();
    const short = document.querySelector<HTMLButtonElement>('[data-early-side="short"]')!;
    short.click();
    expect([...document.querySelectorAll('[data-early-side]')].map((e) => e.getAttribute("aria-pressed"))).toEqual(["false", "true", "false", "true"]);
    expect([earlySide(`/trade/${A}`), earlySide(`/trade/${B}`), earlySide(null)]).toEqual(["short", undefined, undefined]); // it belongs to the address it was pressed at
    expect(takeEarlyOpen()).toBe(true);
    expect(takeEarlyOpen()).toBe(false); // the sheet opens once
    window.history.replaceState(null, "", `/trade/${B}`); (window as unknown as { __LEAN_BOOT__: { mark(): void } }).__LEAN_BOOT__.mark(); // the first picture of the next market
    expect([...document.querySelectorAll('[data-early-side]')].map((e) => e.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "false"]);
  });
});
