// @vitest-environment node
/** The rent when the page's node gives none: the devnet's public node is asked before the app's own figure is used. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection } from "@solana/web3.js";
import { dedupeConnection } from "@/lib/engine/poll";
import { rentFloor, rentFor, resetRentCache } from "@/lib/rent-read";

const CHAIN = (165 + 128) * 2_575;
const page = (f: () => Promise<number>, rpcEndpoint = "https://play.percolator.trade/api/rpc") => ({ rpcEndpoint, getMinimumBalanceForRentExemption: vi.fn(f) });
const next = (answer: unknown, ok = true) => { const f = vi.fn(async (_: string, _o: { body: string }) => ({ ok, json: async () => answer })); vi.stubGlobal("fetch", f); return f; };
beforeEach(() => { resetRentCache(); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("the page's node gives no rent", () => {
  it.each([["it fails", async () => { throw new Error("429"); }], ["it says 0", async () => 0], ["it says a price of another time", async () => (165 + 128) * 6_960]])("%s: the next node is asked, and what is put into the account is under 1.2 of the chain's price", async (_, f) => {
    const c = page(f), ask = next({ result: CHAIN }), v = await rentFor(c, 165);
    expect(v).toBeLessThan(CHAIN * 1.2); expect(v).toBe(CHAIN); expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(1); expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0]).toBe("https://api.devnet.solana.com"); expect(JSON.parse(ask.mock.calls[0]![1].body)).toMatchObject({ method: "getMinimumBalanceForRentExemption", params: [165] });
    expect(await rentFor(c, 165)).toBe(CHAIN); expect(ask).toHaveBeenCalledTimes(1); // kept like any answer
  });
  it("the connection that the app's pages use, with its node refusing: the next node is asked", async () => {
    const ask = next({ result: CHAIN }), refused = vi.fn(async () => new Response("", { status: 429 })); vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = dedupeConnection(new Connection("https://play.percolator.trade/api/rpc", { disableRetryOnRateLimit: true, fetch: refused as never }));
    expect(await rentFor(c, 165)).toBe(CHAIN); expect(refused).toHaveBeenCalledTimes(1); expect(ask).toHaveBeenCalledTimes(1); vi.restoreAllMocks();
  });
  it("it says nothing: after the same wait as before, the next node", async () => {
    vi.useFakeTimers(); const c = page(() => new Promise<number>(() => {})), ask = next({ result: CHAIN }), got = rentFor(c, 165);
    await vi.advanceTimersByTimeAsync(4_000); expect(await got).toBe(CHAIN); expect(ask).toHaveBeenCalledTimes(1);
  });
  it.each([["a price of another time", { result: 5 }, true], ["no number", { result: "500000" }, true], ["an error", { error: { code: 429 } }, true], ["nothing", null, true], ["a refusal", { result: CHAIN }, false]])("the next node says %s: the app's figure, after one request to each, and nothing is kept", async (_, answer, ok) => {
    const c = page(async () => 0), ask = next(answer, ok); expect(await rentFor(c, 165)).toBe(rentFloor(165)); expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(1); expect(ask).toHaveBeenCalledTimes(1);
    await rentFor(c, 165); expect(ask).toHaveBeenCalledTimes(2);
  });
  it("the next node is silent too: two seconds, then the app's figure", async () => {
    vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn((_: string, o: { signal: AbortSignal }) => new Promise((_ok, no) => o.signal.addEventListener("abort", () => no(new Error("aborted")))))); const got = rentFor(page(async () => { throw new Error("429"); }), 165);
    await vi.advanceTimersByTimeAsync(2_000); expect(await got).toBe(rentFloor(165));
  });
  it.each([["a server's own node", "https://api.devnet.solana.com", "devnet"], ["a mainnet page", "https://play.percolator.trade/api/rpc", "mainnet"]])("%s: no other node is asked, the same one once more as before", async (_, at, net) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", net); const c = page(async () => 0, at), ask = next({ result: CHAIN }); expect(await rentFor(c, 165)).toBe(rentFloor(165)); expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(2); expect(ask).not.toHaveBeenCalled();
  });
});
