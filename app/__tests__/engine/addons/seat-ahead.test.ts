/** What is made ready before a press (seat/ahead.ts), on a clock: when it is made, how often, for what, and that nothing goes on after it is no longer wanted. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ahead, LASTS_MS, RENEWALS, RENEW_MS, STILL_MS, WAIT_MOST_MS, WAIT_MS } from "@/lib/engine/addons/seat/ahead";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); });
const kit = (seen = () => true) => { let n = 0; const make = vi.fn(async () => ++n as number | null), a = new Ahead<number>(Date.now, seen); return { a, make }; };
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("a deposit that is made ready before the press", () => {
  it("is made once the amount stands still, and not for each digit", async () => {
    const { a, make } = kit(); a.want("1", make); await pass(100); a.want("10", make); await pass(100); a.want("100", make); await pass(STILL_MS - 1); expect(make).toHaveBeenCalledTimes(0);
    await pass(1); expect(make).toHaveBeenCalledTimes(1); expect(await a.take("100")).toBe(1);
  });
  it("is used once, for the very same wallet, market and amount only", async () => {
    const { a, make } = kit(); a.want("w/m/10", make); await pass(STILL_MS); expect(await a.take("w/m/11")).toBeNull();
    a.want("w/m/10", make); await pass(STILL_MS); expect(await a.take("w/m/10")).toBe(2); expect(await a.take("w/m/10")).toBeNull();
  });
  it("is renewed so that it is young at the press, a few times and no more, and then it is too old", async () => {
    const { a, make } = kit(); a.want("x", make); await pass(STILL_MS + RENEW_MS * 20); expect(make).toHaveBeenCalledTimes(1 + RENEWALS); expect(await a.take("x")).toBeNull();
  });
  it("is not used from LASTS_MS on", async () => {
    for (const [ms, got] of [[LASTS_MS - 1, 1], [LASTS_MS, null]] as const) { let up = true; const { a, make } = kit(() => up); a.want("x", make); await pass(STILL_MS); up = false; /* nobody looks: none is made */ await pass(ms); expect(make).toHaveBeenCalledTimes(1); expect(await a.take("x")).toBe(got); }
  });
  it("one that failed, or that is not there in time, is none: the press goes its own way", async () => {
    const { a } = kit(); a.want("x", async () => { throw new Error("node down"); }); await pass(STILL_MS); expect(await a.take("x")).toBeNull();
    const silent = vi.fn(() => new Promise<number | null>(() => {})); a.want("x", silent); await pass(STILL_MS); let r: unknown = "waits"; void a.take("x").then((v) => { r = v; }); await pass(WAIT_MOST_MS - 1); expect(r).toBe("waits"); await pass(1); expect(r).toBeNull(); expect(silent).toHaveBeenCalledTimes(2);
  });
  it("one that takes long is waited for; from WAIT_MS on a second one is made beside it, and the first that is there counts", async () => {
    const after = (ms: number, v: number | null) => () => new Promise<number | null>((ok) => setTimeout(() => ok(v), ms));
    for (const [times, got, at] of [[[1_000, 600], 1, 1_000], [[1_900, 600], 1, 1_900], [[4_000, 600], 2, WAIT_MS + 600]] as const) {
      const { a } = kit(); let n = 0; const make = vi.fn(() => after(times[n]!, ++n)()); a.want("x", make); await pass(STILL_MS);
      let r: unknown = "waits"; const from = Date.now(); let when = 0; void a.take("x").then((v) => { r = v; when = Date.now() - from; }); await pass(4_500); expect([r, when]).toEqual([got, at]); expect(make).toHaveBeenCalledTimes(at < WAIT_MS ? 1 : 2);
    }
  });
  it("not wanted any more, or the page gone: nothing more is made", async () => {
    const { a, make } = kit(); a.want("x", make); a.want(null); await pass(60_000); expect(make).toHaveBeenCalledTimes(0);
    a.want("x", make); await pass(STILL_MS); a.stop(); await pass(60_000); expect(make).toHaveBeenCalledTimes(1); expect(await a.take("x")).toBeNull();
  });
  it("a box that goes off and on makes no more than one in RENEW_MS", async () => {
    const { a, make } = kit(); for (let i = 0; i < 20; i++) { a.want("x", make); await pass(500); a.want(null); await pass(200); } expect(make.mock.calls.length).toBeLessThanOrEqual(3);
  });
});
