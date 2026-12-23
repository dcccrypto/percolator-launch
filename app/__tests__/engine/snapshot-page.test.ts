/** The page side of the cold-start snapshot (jsdom): the <head> script's promise is picked up, a first gesture / a send / the clock end the replay, a late file is waited for. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { armSnapshot, pageSnapshotFetch, __resetSnapshotForTest, takeBootManifest, snapshotHits, setReplayEndHandler, WAIT_MS, MAX_AGE_MS, MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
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
    expect(net).not.toHaveBeenCalled(); expect(snapshotHits()).toBe(1);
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
