/** The page side of the cold-start snapshot (jsdom): the <head> script's promise is picked up, a first gesture / a send / the clock end the replay, a late file is waited for. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { armSnapshot, bootScript, pageSnapshotFetch, ROLL_MS, setVisitorReads, snapshotUrl, __resetSnapshotForTest, takeBootManifest, setReplayEndHandler, WAIT_MS, MAX_AGE_MS, MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { invalidateReads, readEpoch } from "@/lib/engine/poll";

const call = (f: typeof fetch) => f("/api/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }) });
const snapJson = { v: 1, at: Date.now(), entries: { "getSlot:[]": 42 } };
const setBoot = (b: unknown) => { (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = b; };
let net: ReturnType<typeof vi.fn>;
let page: typeof fetch;
const arm = async (snap: Promise<unknown>) => { setBoot({ snap }); armSnapshot(readEpoch); page = pageSnapshotFetch(net as never); };

beforeEach(() => { __resetSnapshotForTest(); net = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "net" }))); });
afterEach(() => { vi.useRealTimers(); setBoot(undefined); setReplayEndHandler(null); });

describe("pageSnapshotFetch", () => {
  it("answers the first read from the file the head script fetched, with no network call", async () => {
    await arm(Promise.resolve(snapJson));
    expect(await (await call(page)).json()).toEqual({ jsonrpc: "2.0", id: 1, result: 42 });
    expect(net).not.toHaveBeenCalled();
  });
  it("a first click (or key, touch) ends it: the next read is a real one", async () => {
    await arm(Promise.resolve(snapJson));
    await call(page);
    window.dispatchEvent(new Event("pointerdown"));
    expect((await (await call(page)).json()).result).toBe("net");
    expect(net).toHaveBeenCalledTimes(1);
  });
  it("invalidateReads (every send and refresh) ends it", async () => {
    await arm(Promise.resolve(snapJson));
    invalidateReads();
    expect((await (await call(page)).json()).result).toBe("net");
  });
  it("is not used after MAX_AGE_MS", async () => {
    vi.useFakeTimers();
    await arm(Promise.resolve(snapJson));
    await vi.advanceTimersByTimeAsync(10);
    expect((await (await call(page)).json()).result).toBe(42);
    await vi.advanceTimersByTimeAsync(MAX_AGE_MS + 1);
    expect((await (await call(page)).json()).result).toBe("net");
  });
  it("a first read waits for a file still on its way (at most WAIT_MS), then uses it", async () => {
    vi.useFakeTimers();
    let release!: (v: unknown) => void;
    await arm(new Promise((r) => { release = r; }));
    const p = call(page);
    await vi.advanceTimersByTimeAsync(300); release(snapJson);
    expect((await (await p).json()).result).toBe(42);
  });
  it("a file that never comes does not hold the page: after WAIT_MS the read goes to the network", async () => {
    vi.useFakeTimers();
    await arm(new Promise(() => {}));
    const p = call(page);
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect((await (await p).json()).result).toBe("net");
  });
  it("a bad file (wrong shape, failed fetch) is ignored", async () => {
    await arm(Promise.resolve({ v: 9 }));
    expect((await (await call(page)).json()).result).toBe("net");
  });
});

describe("takeBootManifest", () => {
  it("hands the early manifest over once; a failed early fetch or none gives null", async () => {
    setBoot({ manifest: Promise.resolve({ ok: 1 }) });
    expect(await takeBootManifest()).toEqual({ ok: 1 });
    expect(await takeBootManifest()).toBeNull();
    setBoot({ manifest: Promise.resolve(null) }); expect(await takeBootManifest()).toBeNull();
    setBoot(undefined); expect(await takeBootManifest()).toBeNull();
  });
});

describe("what the page already holds from the file is refreshed when the replay ends", () => {
  it("a first gesture after replayed reads refreshes the page's data once", async () => {
    const refresh = vi.fn(); setReplayEndHandler(refresh);
    await arm(Promise.resolve(snapJson));
    await call(page);
    window.dispatchEvent(new Event("pointerdown")); window.dispatchEvent(new Event("keydown"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("click and focusin count as gestures too (screen reader / voice control)", async () => {
    for (const ev of ["click", "focusin", "pointerup"]) {
      __resetSnapshotForTest();
      const refresh = vi.fn(); setReplayEndHandler(refresh);
      await arm(Promise.resolve(snapJson));
      await call(page);
      window.dispatchEvent(new Event(ev));
      expect(refresh, ev).toHaveBeenCalledTimes(1);
      expect((await (await call(page)).json()).result, ev).toBe("net");
    }
  });
  it("no refresh when nothing was replayed, and none for a send/refresh (epoch end)", async () => {
    const refresh = vi.fn(); setReplayEndHandler(refresh);
    await arm(Promise.resolve(snapJson));
    window.dispatchEvent(new Event("pointerdown"));
    expect(refresh).not.toHaveBeenCalled();
    __resetSnapshotForTest(); await arm(Promise.resolve(snapJson)); await call(page);
    invalidateReads(); await call(page);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("the timeout refreshes too, so a page nobody touches does not sit on the file's data until a 60 s poll", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(); setReplayEndHandler(refresh);
    await arm(Promise.resolve(snapJson));
    await vi.advanceTimersByTimeAsync(10);
    await call(page);
    await vi.advanceTimersByTimeAsync(MAX_AGE_MS + 100);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("a file whose reads are already old (late-loading page) is not used, whatever its arrival time", async () => {
    await arm(Promise.resolve({ ...snapJson, at: Date.now() - MAX_TOTAL_AGE_MS - 1000 }));
    expect((await (await call(page)).json()).result).toBe("net");
  });
});

describe("a visitor with no wallet", () => {
  const file = (result: unknown) => new Response(JSON.stringify({ v: 1, at: Date.now(), entries: { "getSlot:[]": result } }));
  let asked: string[];
  const serve = (f: () => Response) => vi.stubGlobal("fetch", vi.fn(async (u: string) => { asked.push(String(u)); return f(); }));
  beforeEach(() => { asked = []; window.history.replaceState(null, "", "/markets"); });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps reading from the shared file after the first load is over: one file for all reads of a cycle, no RPC", async () => {
    serve(() => file(7)); await arm(Promise.resolve(null)); setVisitorReads(true); await Promise.resolve();
    const all = await Promise.all([call(page), call(page), call(page)]);
    expect(await Promise.all(all.map(async (r) => (await r.json()).result))).toEqual([7, 7, 7]);
    expect(asked).toEqual(["/api/lean/snapshot"]); expect(net).not.toHaveBeenCalled();
  });
  it("asks for the file again when its copy is old or the page asked for a refresh", async () => {
    vi.useFakeTimers(); serve(() => file(7)); await arm(Promise.resolve(null)); setVisitorReads(true);
    await call(page); vi.setSystemTime(Date.now() + ROLL_MS + 1); await call(page); expect(asked).toHaveLength(2);
    invalidateReads(); await call(page); expect(asked).toHaveLength(3); expect(net).not.toHaveBeenCalled();
  });
  it("with a wallet connected every read is live, also one whose file was on its way when it connected", async () => {
    let give!: (r: Response) => void; vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => { give = r; })));
    await arm(Promise.resolve(null)); setVisitorReads(true); await new Promise((r) => setTimeout(r));
    const p = call(page); await new Promise((r) => setTimeout(r));
    expect(setVisitorReads(false)).toBe(true); give(file(7));
    expect((await (await p).json()).result).toBe("net");
    expect((await (await call(page)).json()).result).toBe("net");
    expect(setVisitorReads(false)).toBe(false);
  });
  it("a file whose reads are too old is not shown as current; the age is counted by the servers' clocks, not this device's", async () => {
    const at = Date.parse("2020-01-01T00:00:00Z"); // this device is years off
    const aged = (s: number) => new Response(JSON.stringify({ v: 1, at, entries: { "getSlot:[]": 7 } }), { headers: { date: new Date(at + 1_000).toUTCString(), age: String(s) } });
    serve(() => aged(30)); await arm(Promise.resolve(null)); setVisitorReads(true); await Promise.resolve();
    expect((await (await call(page)).json()).result).toBe(7);
    __resetSnapshotForTest(); serve(() => aged(39)); await arm(Promise.resolve(null)); setVisitorReads(true); await Promise.resolve();
    expect((await (await call(page)).json()).result).toBe("net");
  });
  it("a file that cannot be had, or lacks the read, never holds the page: the network answers, and the file is left alone for a while", async () => {
    serve(() => new Response("", { status: 503 })); await arm(Promise.resolve(null)); setVisitorReads(true); await new Promise((r) => setTimeout(r));
    expect((await (await call(page)).json()).result).toBe("net"); await call(page);
    expect(asked).toHaveLength(1); expect(net).toHaveBeenCalledTimes(2);
  });
  it("Create has its own file, asked for by the head script and by the page alike", () => {
    expect([snapshotUrl("/markets"), snapshotUrl("/create"), snapshotUrl("/earn/risk"), snapshotUrl("/earnings")]).toEqual(["/api/lean/snapshot", "/api/lean/snapshot?page=create", "/api/lean/snapshot", "/api/lean/snapshot"]);
    // a browser that remembers a wallet: a visitor's /create leaves the request to the app (list-later.test.ts)
    window.localStorage.setItem("walletName", '"Phantom"'); document.documentElement.removeAttribute("data-no-wallet");
    for (const at of ["/", "/create", "/earn/risk", "/earnings"]) {
      const f = vi.fn(() => Promise.resolve(new Response("null"))), w = {} as Record<string, unknown>;
      new Function("window", "location", "fetch", bootScript(undefined))(w, { pathname: at }, f);
      expect(f).toHaveBeenCalledWith(snapshotUrl(at));
    }
    window.localStorage.removeItem("walletName");
  });
});
