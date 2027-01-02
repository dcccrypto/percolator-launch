// @vitest-environment happy-dom
/**
 * The files a page's Link header asks for, as the <head> script takes them (snapshot.ts). WebKit does not hand a preloaded answer to a later fetch: it is taken from the browser's store, and
 * only when this page's own preload of it has come in over the network. Its age counts the time it has lain there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootScript, MAX_TOTAL_AGE_MS, QUALIFYING_PATH, SNAPSHOT_PATH } from "@/lib/engine/snapshot";

const SLAB = "54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC";
const HEAD = `${SNAPSHOT_PATH}?head=${SLAB}`, BARS = `${SNAPSHOT_PATH}?bars=${SLAB}`;
const win = window as unknown as { __LEAN_BOOT__?: Record<string, unknown> };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; delete win.__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

/** what the engine's resource timing holds of one address */
type Entry = { initiatorType: string; transferSize?: number; responseStart: number };
/** `entries` by address as the page asks for it; `now` = ms since the page was opened, when the script runs */
function page(path: string, entries: Record<string, Entry>, now: number, files: Record<string, () => Response> = {}) {
  window.history.replaceState(null, "", path);
  vi.spyOn(performance, "getEntriesByName").mockImplementation((name) => Object.entries(entries).filter(([u]) => new URL(u, window.location.href).href === name).map(([, e]) => e as unknown as PerformanceEntry));
  vi.spyOn(performance, "now").mockReturnValue(now);
  const get = vi.fn(async (u: string, _o?: RequestInit) => files[u]?.() ?? new Response("", { status: 404 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  return (u: string) => get.mock.calls.filter((c) => c[0] === u).map((c) => c[1]?.cache ?? "default");
}
const came: Entry = { initiatorType: "link", transferSize: 900, responseStart: 500 };
const answer = (body: Record<string, unknown>, old = 0) => () => new Response(JSON.stringify({ v: 1, at: Date.now() - old, ...body }), { headers: { date: new Date().toUTCString(), age: "0" } });
const head = { head: { k: SLAB, n: "SOL", p: "$123.00" } };
const price = () => document.querySelector("[data-early=p]")!.textContent;

describe("a file the page's headers asked for", () => {
  it.each([[`/trade/${SLAB}`, [HEAD, BARS]], ["/create", [QUALIFYING_PATH]], ["/stake", [`${SNAPSHOT_PATH}?funds=1`]]])("%s: once its answer has come in, it is taken from the browser's store", (path, files) => {
    const asked = page(path, Object.fromEntries(files.map((f) => [f, came])), 2_000);
    for (const f of files) expect(asked(f)).toEqual(["force-cache"]);
  });
  it.each([
    ["is still on its way (no entry yet)", {}],
    ["failed, or was itself taken from the store", { [HEAD]: { ...came, transferSize: 0 } }],
    ["is of an engine that says no size", { [HEAD]: { initiatorType: "link", responseStart: 500 } }],
    ["was not the preload", { [HEAD]: { ...came, initiatorType: "fetch" } }],
  ])("one that %s is asked for as ever: an answer of an earlier visit is never taken", (_, entries) => {
    expect(page(`/trade/${SLAB}`, entries, 2_000)(HEAD)).toEqual(["default"]);
  });
  it("the page's other files are asked for as ever", () => {
    const asked = page(`/trade/${SLAB}`, { [HEAD]: came }, 2_000);
    expect(asked(SNAPSHOT_PATH)).toEqual(["default"]);
  });
  it("an engine without resource timing asks as ever", () => {
    window.history.replaceState(null, "", `/trade/${SLAB}`);
    vi.spyOn(performance, "getEntriesByName").mockImplementation(() => { throw new Error("no"); });
    const get = vi.fn(async () => new Response("", { status: 404 })); vi.stubGlobal("fetch", get);
    new Function(bootScript(undefined))();
    expect(get).toHaveBeenCalledWith(HEAD, expect.anything());
  });

  // read 25 s before it was sent; it came in 500 ms after the page was opened
  it.each([[10_000, "$123.00"], [MAX_TOTAL_AGE_MS - 20_000, ""]])("taken %i ms later, its age counts that time: the price drawn is %j", async (lay, said) => {
    vi.useFakeTimers(); document.body.innerHTML = `<span data-early="p"></span>`;
    page(`/trade/${SLAB}`, { [HEAD]: came }, 500 + lay, { [HEAD]: answer(head, 25_000) });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(price()).toBe(said);
  });
  it("a trending list is dated when it came in, not when it was taken", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    page("/create", { [QUALIFYING_PATH]: came }, 7_500, { [QUALIFYING_PATH]: () => new Response("{}") });
    await vi.advanceTimersByTimeAsync(100);
    expect(win.__LEAN_BOOT__!.trendAt).toBe(993_000);
  });
});
