// @vitest-environment node
/** The queue of reads while the node refuses for rate and somebody has pressed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBatchRpc, hurry } from "@/lib/batchRpc";

type Says = "ok" | "refuses" | "silent";
/** a node, and every request that reached it (ms from the start) */
function node() {
  const n = { says: "ok" as Says, asked: [] as number[] }, from = Date.now();
  vi.stubGlobal("fetch", vi.fn((_: string, o: { body: string; signal?: AbortSignal }) => {
    n.asked.push(Date.now() - from);
    const b = JSON.parse(o.body) as { id: number }[];
    if (n.says === "silent") return new Promise((_ok, no) => o.signal?.addEventListener("abort", () => no(new Error("aborted"))));
    return Promise.resolve(n.says === "refuses" ? { ok: false, status: 429, headers: new Headers(), json: async () => ({}) } : { ok: true, status: 200, headers: new Headers(), json: async () => b.map((x) => ({ jsonrpc: "2.0", id: x.id, result: 1 })) });
  }));
  return n;
}
const queue = () => createBatchRpc({ endpoint: "http://localhost/api/rpc", batchWindowMs: 100 });
type Q = ReturnType<typeof queue>;
/** a read, and when and how it ended */
const read = (q: Q, method: string, params: unknown = []) => { const from = Date.now(), r = { at: undefined as number | undefined, good: undefined as boolean | undefined }; q.enqueue(method, params).then((j) => { r.at = Date.now() - from; r.good = !JSON.parse(j).error; }, () => { r.at = Date.now() - from; r.good = false; }); return r; };
/** `n` reads one after the other are refused for good: the cooldown after the last is 2^(n-1) s, 30 at most */
async function cooling(q: Q, n: number) { for (let i = 0; i < n; i++) { const r = read(q, "getAccountInfo", [`x${i}`]); while (r.at === undefined) await vi.advanceTimersByTimeAsync(10); } }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a press and the cooldown after refusals for rate", () => {
  it("a press's read goes through the cooldown at once, and a good answer ends the cooldown for what follows", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); n.says = "ok";
    const calm = hurry(), first = read(q, "getLatestBlockhash"); await pass(100); expect(first).toMatchObject({ good: true });
    const next = read(q, "getAccountInfo", ["y"]); await pass(100); expect(next).toMatchObject({ good: true }); calm();
  });
  it("the same when the read was queued before the press asked for it, and when the press's read is not one that leaves at once", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); n.says = "ok"; const polled = read(q, "getLatestBlockhash");
    const calm = hurry(), pressed = read(q, "getLatestBlockhash"); await pass(100); expect(pressed).toMatchObject({ good: true }); expect(polled).toMatchObject({ good: true }); calm();
    n.says = "refuses"; await cooling(q, 3); n.says = "ok"; const two = hurry(), accounts = read(q, "getMultipleAccounts", [["a"]]); await pass(100); expect(accounts).toMatchObject({ good: true }); two();
  });
  it("with no press a read stands out the cooldown", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); n.says = "ok";
    const r = read(q, "getLatestBlockhash"); await pass(3_000); expect(r.at).toBeUndefined(); await pass(2_000); expect(r).toMatchObject({ good: true });
  });
  it("what is made ready for a press that nobody has made yet leaves as soon, and stands out the cooldown", async () => {
    const n = node(), q = queue(), calm = hurry(false), r = read(q, "getMultipleAccounts", [["a"]]); await pass(60); expect(r).toMatchObject({ good: true });
    n.says = "refuses"; await cooling(q, 3); n.says = "ok"; const late = read(q, "getLatestBlockhash"); await pass(3_000); expect(late.at).toBeUndefined(); await pass(2_000); expect(late).toMatchObject({ good: true }); calm();
  });
  /** the whole of 200 s after the press, with the node refusing all along */
  const refusedAllAlong = async (pressed: boolean) => { const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); const before = n.asked.length, calm = pressed ? hurry() : () => {}, r = read(q, "getLatestBlockhash"); await pass(200_000); calm(); return { asked: n.asked.length - before, ...r }; };
  it("while the node goes on refusing, the try is one of the requests that would be made and not one more, and the press hears no earlier that it failed", async () => {
    const without = await refusedAllAlong(false), pressed = await refusedAllAlong(true); expect(pressed.asked).toBe(without.asked); expect(pressed.at).toBeGreaterThanOrEqual(without.at!); expect(pressed.good).toBe(false);
  });
  it("after a refused try the next refusal is waited for once: the read is back when it would have been", async () => {
    const run = async (pressed: boolean) => {
      const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); const calm = pressed ? hurry() : () => {}, r = read(q, "getLatestBlockhash");
      await pass(4_100); n.says = "ok"; await pass(60_000); calm(); return r;
    };
    const without = await run(false), pressed = await run(true);
    expect([without.good, pressed.good]).toEqual([true, true]); expect(pressed.at).toBeLessThanOrEqual(without.at!);
  });
  it("one try for a press, and one for two presses that come together", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 6); const before = n.asked.length;
    const one = hurry(), two = hurry(); read(q, "getLatestBlockhash"); await pass(50); read(q, "getBalance", ["me"]); await pass(50); read(q, "getAccountInfo", ["z"]); await pass(5_000); expect(n.asked.length - before).toBe(1); one(); two();
  });
  it("a cooldown with half a second or less left is not tried: the read goes when it ends", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 1); await pass(600); n.says = "ok"; const before = n.asked.length;
    const calm = hurry(), r = read(q, "getLatestBlockhash"); await pass(50); expect(n.asked.length).toBe(before); await pass(500); expect(r).toMatchObject({ good: true }); calm();
  });
  it("a silent node holds the try no longer than the cooldown: the reads go when it ends, as they would have", async () => {
    const n = node(), q = queue(); n.says = "refuses"; await cooling(q, 3); n.says = "silent";
    const calm = hurry(), r = read(q, "getLatestBlockhash"); await pass(100); n.says = "ok"; await pass(4_000); expect(r).toMatchObject({ good: true }); expect(r.at).toBeLessThanOrEqual(4_000); calm();
  });
});

describe("a press while the node refuses for rate", () => {
  const reads = async (pressed: boolean) => {
    const n = node(), q = queue(); n.says = "refuses"; read(q, "getAccountInfo", ["first"]); await pass(100); n.says = "ok"; const before = n.asked.length, calm = pressed ? hurry() : () => {};
    for (let i = 0; i < 12; i++) { read(q, "getAccountInfo", [`r${i}`]); await pass(15); }
    await pass(500); calm(); return n.asked.length - before;
  };
  it("sends no more batches than the page without a press", async () => { expect(await reads(true)).toBeLessThanOrEqual(await reads(false)); });
  it("ten seconds after the last refusal a press's reads leave after a moment again", async () => {
    const n = node(), q = queue(); n.says = "refuses"; read(q, "getAccountInfo", ["first"]); await pass(100); n.says = "ok"; await pass(12_000);
    const calm = hurry(), r = read(q, "getAccountInfo", ["later"]); await pass(20); expect(r).toMatchObject({ good: true }); calm();
  });
});
