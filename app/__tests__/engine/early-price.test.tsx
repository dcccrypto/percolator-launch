/** The trade page's frame says the market's name and price as soon as the page file is there, before the app has started: the <head> script writes them, React leaves them alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { bootScript, MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { saidEarly } from "@/lib/engine/early-paint";
import { TradeFrame } from "@/components/lean/app/trade/TradeFrame";

const A = "EBvBpGpaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B = "9J2sSfqZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";
const file = (more = {}) => ({ v: 1, at: Date.now(), entries: {}, first: B, heads: { [A]: { n: "three", p: "$0.0012345" }, [B]: { n: "<b>BONK</b>", p: "" } }, ...more });
const run = async (path: string, answer: unknown) => {
  window.history.replaceState(null, "", path);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: answer !== null, json: async () => answer })));
  new Function(bootScript(undefined))();
};
const said = () => [...document.querySelectorAll("[data-early]")].map((e) => e.textContent);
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
