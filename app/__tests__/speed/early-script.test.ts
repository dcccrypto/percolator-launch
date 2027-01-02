// @vitest-environment happy-dom
/**
 * The first <head> script of a Lean page (snapshot.ts earlyScript, a module marked async) asks for the files the page's headers name before the style sheets are read, and the script after it
 * takes what was asked: each file once, whichever of the two runs first, with its age counted from when it arrived.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { bootScript, earlyScript, MAX_TOTAL_AGE_MS, QUALIFYING_PATH, SNAPSHOT_PATH } from "@/lib/engine/snapshot";

const SLAB = "54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC";
const HEAD = `${SNAPSHOT_PATH}?head=${SLAB}`, BARS = `${SNAPSHOT_PATH}?bars=${SLAB}`;
const win = window as unknown as { __LEAN_BOOT__?: Record<string, unknown>; __LEAN_ASKED__?: unknown };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; delete win.__LEAN_BOOT__; delete win.__LEAN_ASKED__; window.history.replaceState(null, "", "/"); });

/** answers by address; anything else is a 404, as a file this test does not care about */
const serve = (files: Record<string, () => Response>) => {
  const get = vi.fn(async (u: string) => files[u]?.() ?? new Response("", { status: 404 }));
  vi.stubGlobal("fetch", get);
  return { asked: () => get.mock.calls.map((c) => c[0]), of: (u: string) => get.mock.calls.filter((c) => c[0] === u).length };
};
const at = (page: string) => window.history.replaceState(null, "", page);
const early = () => new Function(earlyScript())(), boot = () => new Function(bootScript(undefined))();
/** a file read `old` ms before it arrives, as the servers' Date and Age say */
const answer = (body: Record<string, unknown>, old = 0) => () => new Response(JSON.stringify({ v: 1, at: Date.now() - old, ...body }), { headers: { date: new Date().toUTCString(), age: "0" } });
const FRAME = `<span data-early="p"></span>`;
const price = () => document.querySelector("[data-early=p]")!.textContent;
const head = { head: { k: SLAB, n: "SOL", p: "$123.00" } };

describe("the early asks", () => {
  it.each([
    [`/trade/${SLAB}`, [HEAD, BARS]],
    ["/trade", [`${SNAPSHOT_PATH}?head=`, `${SNAPSHOT_PATH}?bars=`]],
    ["/create", [QUALIFYING_PATH]],
    ["/stake", [`${SNAPSHOT_PATH}?funds=1`]],
  ])("%s: asked by the first script, and not again by the one after it", (page, files) => {
    at(page); const s = serve({});
    early(); expect(s.asked()).toEqual(files);
    boot(); for (const f of files) expect(s.of(f)).toBe(1);
  });
  it.each(["/", "/markets", "/portfolio", "/stake/a", "/trade/a/b"])("%s: the first script asks for nothing", (page) => {
    at(page); const s = serve({});
    early(); expect(s.asked()).toEqual([]);
  });
  it("the first script coming after the other (style sheets already at hand) asks nothing again", () => {
    at(`/trade/${SLAB}`); const s = serve({});
    boot(); early(); expect([s.of(HEAD), s.of(BARS)]).toEqual([1, 1]);
  });
  it("head and bars are waited for 12 s, counted from the start of the page; the trending list 8 s, which the app waits for", () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    at(`/trade/${SLAB}`); serve({}); early(); expect(limit.mock.calls.map((c) => c[0])).toEqual([12_000, 12_000]);
    limit.mockClear(); delete win.__LEAN_ASKED__; at("/create"); early(); expect(limit.mock.calls.map((c) => c[0])).toEqual([8_000]);
  });

  it("a price that arrived early is drawn by the script that runs later", async () => {
    vi.useFakeTimers(); at(`/trade/${SLAB}`); serve({ [HEAD]: answer(head) }); document.body.innerHTML = FRAME;
    early(); await vi.advanceTimersByTimeAsync(3_000); boot(); await vi.advanceTimersByTimeAsync(100);
    expect(price()).toBe("$123.00");
  });
  it("its age counts the time it lay waiting: read 25 s before it arrived and taken 20 s later, it is too old to draw", async () => {
    vi.useFakeTimers(); at(`/trade/${SLAB}`); serve({ [HEAD]: answer(head, 25_000) }); document.body.innerHTML = FRAME;
    early(); await vi.advanceTimersByTimeAsync(MAX_TOTAL_AGE_MS - 20_000); boot(); await vi.advanceTimersByTimeAsync(4_000);
    expect(price()).toBe("");
  });
  it.each([["refused", () => new Response("", { status: 503 })], ["nonsense", () => new Response("<html>")]])("an answer that is %s draws nothing, and the page stands as without it", async (_, reply) => {
    vi.useFakeTimers(); at(`/trade/${SLAB}`); serve({ [HEAD]: reply, [BARS]: reply }); document.body.innerHTML = FRAME;
    early(); boot(); await vi.advanceTimersByTimeAsync(4_000);
    expect(price()).toBe("");
  });
  it("a trending list is dated when it arrived, not when the later script saw it", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000); at("/create"); serve({ [QUALIFYING_PATH]: () => new Response("{}") });
    early(); await vi.advanceTimersByTimeAsync(5_000); boot(); await vi.advanceTimersByTimeAsync(100);
    expect(win.__LEAN_BOOT__!.trendAt).toBe(1_000_000);
  });

  it("is the first script of the page's <head>, a module marked async: a classic script before it would wait for the style sheets, and this one could not run before that one had", () => {
    const layout = readFileSync(path.resolve(__dirname, "../../app/layout.tsx"), "utf8"), head = layout.slice(layout.indexOf("<head>"), layout.indexOf("</head>"));
    const scripts = [...head.matchAll(/<(script|Script)\b[^>]*?(?=dangerouslySetInnerHTML|src=|\/>|\n)/g)].map((m) => m[0].trim());
    expect(scripts[0]).toBe('<script id="lean-early" type="module" async');
    expect(head).toContain(`<script id="lean-early" type="module" async dangerouslySetInnerHTML={{ __html: earlyScript() }} />`);
    expect(head.indexOf(`<script id="lean-boot"`)).toBeGreaterThan(head.indexOf(`<script id="lean-early"`));
  });
});
