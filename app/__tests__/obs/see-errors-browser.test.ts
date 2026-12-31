// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const SECOND = "https://inbox.example/report";
type Call = { url: string; body: any; init: RequestInit };

describe("what a visitor sees go wrong reaches us", () => {
  let calls: Call[], answer: (url: string) => Promise<Response>;
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    delete (window as any).__percObs; localStorage.clear(); sessionStorage.clear(); document.body.innerHTML = "";
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("NEXT_PUBLIC_OBS_BEACON_URL", SECOND);
    calls = []; answer = async () => new Response(null, { status: 204 });
    vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("client-error") || url === SECOND) calls.push({ url, body: JSON.parse(String(init.body)), init });
      return answer(url);
    }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const start = async () => { const m = await import("@/lib/obs/report/client"); m.installReporter(); return m; };
  const tick = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);
  const events = () => calls.flatMap((c) => c.body.events);

  it("an error box on the page is reported once, with page, build, browser and visit; a standing banner is not", async () => {
    await start();
    document.body.innerHTML = `<div data-obs="off" role="alert">TEST BUILD</div><div data-testid="lean-unavailable" data-obs="error" role="alert">The network is busy. It retries on its own.</div>`;
    await tick();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ kind: "shown", level: "error", msg: "The network is busy. It retries on its own.", action: "lean-unavailable", page: "/" });
    expect(calls[0]!.body.visit).toMatch(/^[a-f0-9]{16}$/);
    expect(calls[0]!.body.browser).toMatch(/-desktop|-ios|-android/);
    // the same box drawn again is counted, not sent each time
    document.body.innerHTML = ""; await tick(500);
    for (let i = 0; i < 3; i++) { document.body.innerHTML = `<div data-testid="lean-unavailable" data-obs="error">The network is busy. It retries on its own.</div>`; await tick(500); document.body.innerHTML = ""; await tick(500); }
    expect(calls).toHaveLength(1);
    await tick(31_000);
    expect(events()[1].n).toBeGreaterThanOrEqual(1);
  });

  it("the build is named by twelve digits of its commit, which our scrubber lets through (it made \"[redacted]\" of the whole one: 181 of 190 visits)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_RELEASE", "845ee1c2db58d4a0801d91480da53d8973d83f2b"); await start();
    document.body.innerHTML = `<div data-testid="lean-unavailable" data-obs="error" role="alert">The network is busy.</div>`; await tick();
    const { cleanBatch } = await import("@/lib/obs/report/sanitize"); expect(calls[0]!.body.build).toBe("845ee1c2db58"); expect(cleanBatch(calls[0]!.body)!.build).toBe("845ee1c2db58");
  });

  it("a calm line that something did not load is recorded too, as a warning", async () => {
    await start();
    document.body.innerHTML = `<div data-testid="lean-unavailable">Still loading. Trying again every few seconds.</div><div role="status" data-testid="lean-updating">Updating. Prices from 40 s ago.</div><div data-testid="lean-trade-retrying">Still loading.</div>`;
    await tick();
    expect(events().map((e) => [e.kind, e.level, e.action])).toEqual([["shown", "warn", "lean-unavailable"], ["shown", "warn", "lean-updating"], ["shown", "warn", "lean-trade-retrying"]]);
  });

  it("a refused request is recorded with path, status, time and RPC method, and goes with what is shown after it", async () => {
    await start();
    answer = async (url) => new Response(null, { status: url === "/api/rpc" ? 429 : 204 });
    await fetch("/api/rpc", { method: "POST", body: JSON.stringify([{ method: "getSlot", params: ["SECRET-PARAM"] }]) });
    document.body.innerHTML = `<div data-obs="error">The network is busy.</div>`;
    await tick();
    const req = events().find((e) => e.kind === "request");
    expect(req.req).toMatchObject({ path: "/api/rpc", method: "POST", status: 429, rpc: "getSlot" });
    expect(events().find((e) => e.kind === "shown").reqs[0]).toMatchObject({ path: "/api/rpc", status: 429 });
    expect(JSON.stringify(calls)).not.toContain("SECRET-PARAM");
  });

  it("our own route down: the second address gets it; both down: kept, and sent later", async () => {
    const m = await start();
    answer = async (url) => new Response(null, { status: url === SECOND ? 204 : 502 });
    m.noteError(new Error("first failure"));
    await tick();
    expect(calls.map((c) => c.url)).toEqual(["/api/lean/client-error", SECOND]);
    expect((calls[1]!.init.headers as Record<string, string>)["content-type"]).toBe("text/plain");
    calls = []; answer = async () => { throw new TypeError("offline"); };
    m.noteError(new Error("second failure"));
    await tick();
    expect(JSON.parse(localStorage.getItem("obs.queue")!)).toHaveLength(1);
    calls = []; answer = async () => new Response(null, { status: 204 });
    await tick(31_000);
    expect(events().map((e) => e.msg)).toContain("second failure");
    expect(localStorage.getItem("obs.queue")).toBeNull();
  });

  it("a request that gets no answer is said while it still waits", async () => {
    await start();
    answer = (url) => (url === "/api/rpc" ? new Promise<Response>(() => {}) : Promise.resolve(new Response(null, { status: 204 })));
    void fetch("/api/rpc", { method: "POST", body: JSON.stringify({ method: "getBalance" }) });
    await tick(14_000);
    expect(events()[0]).toMatchObject({ kind: "request", msg: "no answer after 12 s", req: { path: "/api/rpc", rpc: "getBalance" } });
  });

  it("a page that is still loading after five seconds is recorded, and when it did load", async () => {
    await start();
    document.body.innerHTML = `<div data-testid="lean-loading"></div>`;
    await tick(8_000);
    expect(events()[0]).toMatchObject({ kind: "slow", level: "warn", msg: "page still loading after 5 s" });
    document.body.innerHTML = "<main>ok</main>";
    await tick(3_000);
    expect(events()[1]).toMatchObject({ kind: "slow", msg: "page loaded late" });
  });

  it("the trade page's and the lists' own skeletons count as loading too", async () => {
    await start();
    document.body.innerHTML = `<div data-testid="lean-trade-loading"></div>`;
    await tick(8_000);
    expect(events()[0]).toMatchObject({ kind: "slow", msg: "page still loading after 5 s" });
  });

  it("the order ticket's own messages: a bad status is an error, why nothing can be pressed is a warning", async () => {
    await start();
    document.body.innerHTML = `<div data-testid="seat-status" data-kind="bad" role="status">Not filled. The price moved.</div><p data-testid="seat-stop">Fast trading is down, so nothing can be opened right now.</p>`;
    await tick();
    expect(events().filter((e) => e.kind === "shown").map((e) => [e.level, e.action])).toEqual([["error", "seat-status"], ["warn", "seat-stop"]]);
  });

  it("switched off: fetch is not touched and nothing is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "");
    const before = window.fetch;
    const m = await start();
    m.noteError(new Error("x")); await tick();
    expect(window.fetch).toBe(before); expect(calls).toEqual([]);
  });
});
