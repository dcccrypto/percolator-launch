/** What is made ready before a press (seat/ahead.ts), on a clock: when it is made, how often, for what, and that nothing goes on after it is no longer wanted. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ahead, LASTS_MS, RENEWALS, RENEW_MS, STILL_MS, WAIT_MS } from "@/lib/engine/addons/seat/ahead";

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
    a.want("x", () => new Promise(() => {})); await pass(STILL_MS); let r: unknown = "waits"; void a.take("x").then((v) => { r = v; }); await pass(WAIT_MS - 1); expect(r).toBe("waits"); await pass(1); expect(r).toBeNull();
  });
  it("not wanted any more, or the page gone: nothing more is made", async () => {
    const { a, make } = kit(); a.want("x", make); a.want(null); await pass(60_000); expect(make).toHaveBeenCalledTimes(0);
    a.want("x", make); await pass(STILL_MS); a.stop(); await pass(60_000); expect(make).toHaveBeenCalledTimes(1); expect(await a.take("x")).toBeNull();
  });
  it("a box that goes off and on makes no more than one in RENEW_MS", async () => {
    const { a, make } = kit(); for (let i = 0; i < 20; i++) { a.want("x", make); await pass(500); a.want(null); await pass(200); } expect(make.mock.calls.length).toBeLessThanOrEqual(3);
  });
});
