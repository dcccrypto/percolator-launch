/** The chart library's large files are asked for beside the trade page's code, one after the other; nowhere else, and never where another chart is shown. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tvAheadFiles } from "@/lib/tv/files";

const A = "/charting_library/bundles/library.0a1b.js", B = "/charting_library/bundles/chartapi-local-transport-direct.2c3d.js";
const asked: string[] = [];
/** jsdom says it is made by Apple */
const maker = (name: string) => Object.defineProperty(window.navigator, "vendor", { value: name, configurable: true });
let answer: () => Promise<Response>;
const arrive = async (at: string) => { window.history.replaceState(null, "", at); const m = await import("@/lib/tv/ahead"); m.libraryForThisVisit(); await new Promise((r) => setTimeout(r, 0)); return m; };

beforeEach(() => {
  vi.resetModules(); asked.length = 0; answer = async () => new Response("x");
  vi.stubEnv("NEXT_PUBLIC_TV_LIBRARY_VERSION", "v1.0.0"); vi.stubEnv("NEXT_PUBLIC_TV_AHEAD", `${A} ${B}`);
  vi.stubGlobal("fetch", vi.fn((u: string) => { asked.push(u); return answer(); })); maker("Google Inc.");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

describe("the chart library's files", () => {
  it("come with the trade page's code, each once", async () => {
    const m = await arrive("/trade/abc");
    m.fetchLibraryAhead();
    await vi.waitFor(() => expect(asked).toEqual([A, B]));
  });
  it("the second waits for the first", async () => {
    answer = () => new Promise(() => {});
    await arrive("/trade/abc");
    expect(asked).toEqual([A]);
  });
  it("are not asked for where the code was only fetched ahead, but when a chart is drawn there", async () => {
    const m = await arrive("/markets");
    expect(asked).toEqual([]);
    m.fetchLibraryAhead();
    await vi.waitFor(() => expect(asked).toEqual([A, B]));
  });
  it("stop when the visitor goes to another page", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((u: string, o?: RequestInit) => { asked.push(u); signal = o?.signal ?? undefined; return new Promise(() => {}); }));
    await arrive("/trade/abc");
    const { pressed } = await import("@/lib/chart-first");
    pressed("/trade/def");
    expect(signal?.aborted).toBe(false);
    pressed("/stake");
    expect(signal?.aborted).toBe(true);
  });
  it("one that fails is left to the library, without an error of ours", async () => {
    answer = async () => { throw new TypeError("offline"); };
    await arrive("/trade/abc");
    expect(asked).toEqual([A]);
  });
  it.each([["the plain chart was asked for", "/trade/abc?chart=lwc", "v1.0.0", ""], ["a build without the library", "/trade/abc", "", ""], ["the library is switched off", "/trade/abc", "v1.0.0", "lwc"]])("%s: none", async (_n, at, version, engine) => {
    vi.stubEnv("NEXT_PUBLIC_TV_LIBRARY_VERSION", version); vi.stubEnv("NEXT_PUBLIC_CHART_ENGINE", engine);
    (await arrive(at)).fetchLibraryAhead();
    expect(asked).toEqual([]);
  });
  describe("in Apple's browsers, which do not join a request to one on its way", () => {
    const soon = async (p: Promise<void>) => { let done = false; void p.then(() => { done = true; }); await new Promise((r) => setTimeout(r, 20)); return done; };
    beforeEach(() => maker("Apple Computer, Inc."));
    it("the chart may begin when both are here", async () => {
      let come = (_: Response) => {}; answer = () => new Promise((r) => { come = r; });
      const next = () => { come(new Response("x")); };
      const m = await arrive("/trade/abc"), here = m.libraryHere(5_000);
      expect(await soon(here)).toBe(false);
      next();
      expect(await soon(here)).toBe(false);
      expect(asked).toEqual([A, B]);
      next();
      expect(await soon(here)).toBe(true);
    });
    it("the chart does not wait for one that failed, was stopped, was never asked for, or is late", async () => {
      answer = async () => { throw new TypeError("offline"); };
      expect(await soon((await arrive("/trade/abc")).libraryHere(5_000))).toBe(true);
      vi.resetModules();
      vi.stubGlobal("fetch", vi.fn((_u: string, o: RequestInit) => new Promise((_r, no) => o.signal!.addEventListener("abort", () => no(new DOMException("", "AbortError"))))));
      const m = await arrive("/trade/abc"), here = m.libraryHere(5_000);
      expect(await soon(here)).toBe(false);
      (await import("@/lib/chart-first")).pressed("/stake");
      expect(await soon(here)).toBe(true);
      vi.resetModules();
      expect(await soon((await arrive("/markets")).libraryHere(5_000))).toBe(true);
      vi.resetModules(); vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
      expect(await soon((await arrive("/trade/abc")).libraryHere(5))).toBe(true);
    });
  });
  it("in the others the chart begins at once, for its own request joins ours", async () => {
    answer = () => new Promise(() => {});
    const m = await arrive("/trade/abc"); let done = false; void m.libraryHere(5_000).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(true);
  });
  it("are found by name at build time; a library without them gives none", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tv-"));
    try {
      for (const f of ["library.0a1b.js", "library.0a1b.css", "en.1.library.0a1b.js", "chartapi-local-transport-direct.2c3d.js", "runtime.ff.js"]) writeFileSync(path.join(dir, f), "");
      expect(tvAheadFiles(dir)).toBe(`${A} ${B}`);
    } finally { rmSync(dir, { recursive: true }); }
    expect(tvAheadFiles(path.join(dir, "gone"))).toBe("");
  });
});
