// @vitest-environment happy-dom
/** the hook keeps every answer of a press until it is dismissed (ui-lp-exit-min-1222; old r4 F1: the answer must outlive the market's card), and one press at a time. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, render, renderHook, act } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

const me = Keypair.generate().publicKey, cfgA = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
const cache = new Map();
vi.mock("swr", () => ({ default: () => ({ data: { items: [], incomplete: false, unchecked: false, uncheckedKey: "", closedKey: "" }, error: undefined, mutate: async () => [] }), useSWRConfig: () => ({ cache }) })); // the reads' times are kept per SWR cache (usePolled)
const press = vi.fn();
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), withdrawPress: (...a: unknown[]) => press(...a) }));
const opening = vi.fn(), unclear = { on: false };
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/enable")>()), openTradingFlow: (...a: unknown[]) => opening(...a), depositUnclear: () => unclear.on }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { readStart } from "@/lib/engine/addons/views/start-money";
import { REFILL_BUSY, OPEN_NOT_SHOWN } from "@/lib/engine/addons/views/enable";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";

const ctx = {} as never;
beforeEach(() => press.mockReset());

describe("lpWithdraw results", () => {
  it("every answer is kept (newest first) until dismissed; a refusal and a sent withdrawal alike; the page refreshes its balances after each (pressCount)", async () => {
    press.mockResolvedValueOnce({ kind: "refused", code: 1037, text: "keeps at least (1037)" }).mockResolvedValueOnce({ kind: "sent", signature: "s".repeat(64), amount: 5n, src: 1, cfgAddress: cfgA, market: PublicKey.default, at: 1 });
    const { result } = renderHook(() => useMarketLimits(ctx, me));
    expect(result.current.lpResults).toEqual([]);
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, src: 1, amount: 5_000_000n }); });
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, src: 1, amount: 5n }); });
    expect(result.current.lpResults.map((r) => r.outcome.kind)).toEqual(["sent", "refused"]);
    expect(result.current.pressCount).toBe(2); expect(result.current.busy).toBeNull(); expect(result.current.status).toBeNull();
    expect(result.current.lpResults[0].cfg).toBe(cfgA.toBase58()); expect(result.current.lpResults[0].amount).toBe(5n);
    const id = result.current.lpResults[1].id;
    act(() => result.current.dismissLpResult(id));
    expect(result.current.lpResults.map((r) => r.outcome.kind)).toEqual(["sent"]); // only the dismissed one is gone
  });
  it("every press carries the rule on the starting money, whatever the page looked like", async () => {
    press.mockResolvedValue({ kind: "refused", code: null, text: "x" }); const { result } = renderHook(() => useMarketLimits(ctx, me)); await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, amount: 5n }); });
    expect(press.mock.calls[0]![1]).toEqual({ cfgAddress: cfgA, amount: 5n, startOf: readStart });
  });
  it("a press that throws is still an answer on the page ('may still have gone through'), never silence", async () => {
    press.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => useMarketLimits(ctx, me));
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, src: 0, amount: 1n }); });
    expect(result.current.lpResults[0].outcome).toMatchObject({ kind: "failed", maybeSent: true });
    expect((result.current.lpResults[0].outcome as { text: string }).text).toMatch(/may still have gone through/);
  });
  it("the wallet is the one connected: a press with no wallet connected says so", async () => {
    const { result } = renderHook(() => useMarketLimits(null, me));
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, src: 0, amount: 1n }); });
    expect(press).not.toHaveBeenCalled();
    expect(result.current.lpResults[0].outcome).toMatchObject({ kind: "refused" });
  });
  it("the amount box hears how its press ended: sent, refused, declined, unclear, thrown", async () => {
    const heard: string[] = [], { result } = renderHook(() => useMarketLimits(ctx, me));
    press.mockResolvedValueOnce({ kind: "sent", signature: "s".repeat(64), amount: 5n, src: 0, cfgAddress: cfgA, market: PublicKey.default, at: 1 }).mockResolvedValueOnce({ kind: "refused", code: 1037, text: "x" })
      .mockResolvedValueOnce({ kind: "failed", text: "declined", maybeSent: false }).mockResolvedValueOnce({ kind: "failed", text: "x", maybeSent: true }).mockRejectedValueOnce(new Error("boom"));
    for (let i = 0; i < 5; i++) await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfgA, src: 0, amount: 5n }, (o) => heard.push(o)); });
    expect(heard).toEqual(["landed", "failed", "failed", "unknown", "unknown"]);
  });
});

describe("a press that waits for a busy RPC", () => {
  it("stops once the page is left: no wallet prompt later", async () => {
    let d!: { stopped: () => boolean }, end = () => {};
    opening.mockImplementationOnce((x) => { d = x; return new Promise<void>((r) => { end = r; }); });
    const { result, unmount } = renderHook(() => useMarketLimits(ctx, me));
    await act(async () => { void result.current.enableTrading({} as never); await Promise.resolve(); });
    expect(d.stopped()).toBe(false);
    unmount();
    expect(d.stopped()).toBe(true);
    end();
  });
});

describe("the status line", () => {
  it("a new press does not show the last action's line", async () => {
    const { result } = renderHook(() => useMarketLimits(ctx, me));
    opening.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.enableTrading({} as never); });
    expect(result.current.status).toBe("Trading is open");
    let stop = () => {};
    opening.mockImplementationOnce(() => new Promise<void>((res) => { stop = res; }));
    let run!: Promise<unknown>;
    await act(async () => { run = result.current.enableTrading({} as never) as unknown as Promise<unknown>; await Promise.resolve(); });
    expect([result.current.busy, result.current.status]).toEqual(["enable trading", null]);
    await act(async () => { stop(); await run; });
  });
});

it("a withdrawal starts with nothing left of the press before, and every press says what it is about", async () => {
  const market = Keypair.generate().publicKey, { result: r } = renderHook(() => useMarketLimits(ctx, me)); let say!: (s: string | null) => void, end!: (x: unknown) => void;
  opening.mockImplementationOnce(async (d: { onStatus: (s: string) => void }) => { d.onStatus("Waiting for your wallet…"); throw new Error("User rejected the request."); }); await act(async () => { await r.current.enableTrading({ market } as never); });
  expect(r.current).toMatchObject({ status: "Waiting for your wallet…", statusOf: market.toBase58(), busy: null }); expect(r.current.actionError).toBeTruthy();
  press.mockImplementationOnce((d: { onStatus: (s: string | null) => void }) => { say = d.onStatus; return new Promise((y) => { end = y; }); }); let out!: Promise<void>; await act(async () => { out = r.current.lpWithdraw({ cfgAddress: cfgA, amount: 5n }); });
  expect(r.current).toMatchObject({ busy: "withdraw liquidity", status: null, statusTx: null, actionError: null, statusOf: cfgA.toBase58() }); act(() => say("Checking the withdrawal with the network…")); expect(r.current.status).toContain("Checking"); await act(async () => { end({ kind: "refused", code: null, text: "no" }); await out; }); expect(r.current.status).toBeNull();
  opening.mockResolvedValueOnce({ signature: "sig" }); await act(async () => { await r.current.enableTrading({ market } as never); }); expect(r.current).toMatchObject({ status: "Trading is open", statusTx: "sig", statusOf: market.toBase58() }); press.mockImplementationOnce(() => new Promise((y) => { end = y; })); await act(async () => { out = r.current.lpWithdraw({ cfgAddress: cfgA, amount: 5n }); }); expect(r.current).toMatchObject({ status: null, statusTx: null }); await act(async () => { end({ kind: "refused", code: null, text: "no" }); await out; });
});
it.each([["updateFunding"], ["updateLimits"], ["endMarket"], ["settleOthers"]] as const)("%s says on which market it was pressed", async (what) => {
  const cfg = Keypair.generate().publicKey, { result: r } = renderHook(() => useMarketLimits(ctx, me)); await act(async () => { await r.current[what]!(cfg); }); expect(r.current.actionError).toBeTruthy(); expect(r.current.statusOf).toBe(cfg.toBase58());
});

describe("a vault that is filled (small-fixes-1231): the creator's page has no other line for it", () => {
  const market = Keypair.generate().publicKey, said = () => document.body.textContent ?? "";
  const pressed = async (refill: boolean, flow: () => Promise<unknown>) => {
    act(() => __clearToastsForTest()); cleanup(); render(<Toaster />); const { result: r } = renderHook(() => useMarketLimits(ctx, me)), was = r.current.pressCount; opening.mockImplementationOnce(flow);
    await act(async () => { await r.current.enableTrading({ market, refill } as never); }); expect(r.current.pressCount, "the vault on the page is read again at once").toBe(was + 1); return r.current;
  };
  it("a refill that landed is said, with its transaction, and the vault is read again at once", async () => {
    const now = await pressed(true, async () => ({ signatures: ["sig9"], state: {} })); expect(said()).toContain("Your USDC is in your vault."); expect(now.statusTx).toBe("sig9");
    await pressed(false, async () => ({ signatures: ["sig8"], state: {} })); expect(said()).toContain("Your vault is filled and the market is open.");
  });
  it("another tab was quicker: nothing is said to have gone in", async () => { await pressed(true, async () => ({ signatures: [], state: {} })); expect(said()).toContain("The market is open already. Nothing was sent."); expect(said()).not.toContain("Your USDC is in"); });
  it("a refusal is said with its reason; one that may still land is never told that no money moved", async () => {
    await pressed(true, async () => { throw new Error("User rejected the request."); }); expect(said()).toContain("You declined in your wallet."); expect(said()).toContain("No money moved.");
    await pressed(true, async () => { throw new Error(OPEN_NOT_SHOWN); }); expect(said()).toContain("has not shown it yet"); expect(said()).not.toContain("No money moved");
    // signed, and the connection broke: the chain may have it
    unclear.on = true; try { await pressed(true, async () => { throw new Error("fetch failed"); }); expect(said()).toContain("cannot reach"); expect(said()).not.toContain("No money moved"); expect(said()).toContain("It may still go through.");
      // the network said that it did not take it: not both at once
      await pressed(true, async () => { throw new Error(REFILL_BUSY); }); expect(said()).toContain("did not take your deposit"); expect(said()).not.toContain("It may still go through"); } finally { unclear.on = false; }
  });
});
