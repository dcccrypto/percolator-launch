// @vitest-environment happy-dom
/** The bug hunt of 24 Dec: slot time from the chain, one wallet action at a time also across pages, a button that names what it does, an unfinished launch that names itself. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, renderHook, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { STILL_OUT, __endOtherForTest, startOther, useOtherAction } from "@/hooks/lean/otherAction";
import { __slotSecondsForTest, learnSlotSeconds, perEightHours, secondsOf, secsToSlots, slotSeconds, slotsToText } from "@/lib/engine/slot-time";

const w = vi.hoisted(() => ({ me: null as unknown }));
const U = 1_000_000n, one = Keypair.generate().publicKey, two = Keypair.generate().publicKey;
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: Keypair.generate().publicKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null, marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  error: null, busy: false, status: null, pending: null as unknown, last: null, waiting: null, watchFeed: () => {}, launch: vi.fn(), resume: vi.fn(),
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
vi.mock("@/hooks/useWalletCompat", () => { const c = new Map<unknown, object>(); return { useWalletCompat: () => { if (!c.has(w.me)) c.set(w.me, { publicKey: w.me, connected: !!w.me, signTransaction: async (x: unknown) => x }); return c.get(w.me)!; }, useConnectionCompat: () => ({ connection: null }) }; });
import { useEarnRunner } from "@/hooks/lean/addons/useEarnRunner";
import { BufferTrancheList } from "@/components/lean/addons/BufferTranchePanel";
import { PositionNftList } from "@/components/lean/addons/PositionNftPanel";
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";

beforeEach(() => { w.me = one; });
afterEach(() => { cleanup(); vi.useRealTimers(); __forgetTypedForTest(); __endOtherForTest(); __slotSecondsForTest(); L.pending = null; L.launch.mockReset(); L.resume.mockReset(); });
const samples = (numSlots: number) => [{ numSlots, samplePeriodSecs: 60 }, { numSlots, samplePeriodSecs: 60 }];

describe("how long a slot takes comes from the chain", () => {
  it("devnet at 252 slots a minute: 150 slots are 36 s, 1500 are 6 min, 72,000 are 4.8 h; the rate per 8 hours is what 8 hours cost", async () => {
    expect([slotsToText(150n), slotsToText(1500n), perEightHours(100n)]).toEqual(["60 s", "10 min", 100n]); // nominal, until the chain has told
    await learnSlotSeconds({ getRecentPerformanceSamples: async () => samples(252) } as never);
    expect(slotSeconds()).toBe(0.238); expect([slotsToText(150n), slotsToText(1500n), slotsToText(72_000n), secsToSlots(600n), perEightHours(100n)]).toEqual(["36 s", "6 min", "4.8 h", 2521n, 168n]);
  });
  it("no answer, or one that makes no sense: the nominal 0.4 s; asked once per visit", async () => {
    expect([secondsOf([]), secondsOf(samples(0)), secondsOf(samples(1)), secondsOf(samples(150))]).toEqual([null, null, null, 0.4]);
    const ask = vi.fn(async () => { throw new Error("429"); }), conn = { getRecentPerformanceSamples: ask } as never;
    await learnSlotSeconds(conn); await learnSlotSeconds(conn); expect([slotSeconds(), ask.mock.calls.length]).toEqual([0.4, 1]);
  });
  it("/create: untouched, the chain gets the same 1500 slots as before and the page says how long they are here; 300 typed seconds are 300 seconds, and more than the program takes is refused with the real limits", async () => {
    __slotSecondsForTest(0.238); render(<CreateMarketPanel ctx={{ conn: {}, dep: { feedRelay: null } } as never} />); await act(async () => {});
    const age = screen.getByTestId("launcher-age") as HTMLInputElement; expect(age.value).toBe("357"); expect(screen.getByTestId("launcher-age-note").textContent).toContain("357 seconds, about 6 minutes");
    fireEvent.click(screen.getByTestId("launcher-submit")); expect(L.launch.mock.calls[0][0].maxStaleness).toBe(1500n);
    fireEvent.change(age, { target: { value: "300" } }); fireEvent.click(screen.getByTestId("launcher-submit")); expect(L.launch.mock.calls[1][0].maxStaleness).toBe(1261n);
    fireEvent.change(age, { target: { value: "600" } }); expect(screen.getByTestId("launcher-submit")).toBeDisabled(); expect(screen.getByTestId("launcher-problems").textContent).toMatch(/1500 slots \(about \d+-357 seconds\)/);
  });
});

const M = Keypair.generate().publicKey, m = M.toBase58();
const buffer = (over: { now: bigint; unlock: bigint }) => {
  const row = { address: Keypair.generate().publicKey, receipt: { shares: 10n * U, pending: 5n * U, unlock: over.unlock } };
  const card = { address: M, problems: [], view: { cfg: { minDeposit: U, exitDelay: 600n, exitWindow: 150n, market: M }, decimals: 6, imReceipt: {}, now: over.now }, quote: { disclosure: ["t"], books: { L: { sv: 100n * U, claim: 100n * U, jv: 100n * U, jclaim: 100n * U }, seniorShares: 100n * U, decimals: 6 }, depositsBlocked: false, problems: [] }, receipts: [row] };
  return { row, data: { cards: [card], error: null, status: null, actionError: null, busy: null, refresh: async () => {}, deposit: async () => {}, requestExit: async () => {}, cancelExit: async () => {}, completeExit: async () => {} } as never };
};
it("a buffer withdrawal becomes ready between two reads, counts down its 36 s, and says when they are over", () => {
  vi.useFakeTimers(); __slotSecondsForTest(0.24); const { row, data } = buffer({ now: 1000n, unlock: 1010n }), k = row.address.toBase58();
  render(<BufferTrancheList connected data={data} />); const li = () => screen.getByTestId(`bt-receipt-${k}`), go = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  expect(li().dataset.state).toBe("waiting"); expect(screen.queryByTestId(`bt-complete-${k}`)).toBeNull();
  go(3_000); expect(li().dataset.state).toBe("ready"); expect(screen.getByTestId(`bt-complete-${k}`)).toBeEnabled(); expect(li().textContent).toMatch(/Complete it now, about 3\d s left/);
  go(20_000); expect(li().textContent).toMatch(/about 1\d s left/); go(20_000); expect(li().dataset.state).toBe("missed");
});

describe("one wallet action at a time, also when the page is left", () => {
  const hook = () => renderHook(() => useEarnRunner({} as never, async () => {}));
  const never = () => new Promise<void>(() => {});
  it("the page is left while the wallet is asked and opened again: busy, it says why, and a second press sends nothing", async () => {
    const first = hook(); act(() => { void first.result.current.run("complete withdrawal", never); }); first.unmount();
    const again = hook(), fn = vi.fn(async () => {}), heard = vi.fn(); expect([again.result.current.busy, again.result.current.status]).toEqual(["complete withdrawal", STILL_OUT]);
    await act(async () => { await again.result.current.run("complete withdrawal", fn, heard); }); expect(fn).not.toHaveBeenCalled(); expect(heard).toHaveBeenCalledWith("failed");
  });
  it("it ends: the page that is open now is free again, without words of the other", async () => {
    let end!: () => void; const first = hook(); act(() => { void first.result.current.run("redeem", () => new Promise<void>((r) => { end = r; })); }); first.unmount();
    const again = hook(); expect(again.result.current.busy).toBe("redeem"); await act(async () => { end(); }); expect([again.result.current.busy, again.result.current.status]).toEqual([null, null]);
  });
  it("the page is left, or the wallet changed, before the wallet opens: the flow is told to stop", async () => {
    const seen: (() => boolean)[] = [], fn = async (d: { stopped?: () => boolean }) => { seen.push(d.stopped!); await never(); };
    const a = hook(); act(() => { void a.result.current.run("deposit", fn); }); expect(seen[0]()).toBe(false); a.unmount(); expect(seen[0]()).toBe(true); __endOtherForTest();
    const b = hook(); act(() => { void b.result.current.run("deposit", fn); }); expect(seen[1]()).toBe(false); w.me = two; b.rerender(); expect(seen[1]()).toBe(true);
  });
  it("a second action never shows the words of the first", async () => {
    const h = hook(); await act(async () => { await h.result.current.run("deposit", async () => {}); }); expect(h.result.current.status).toBe("deposit: done");
    act(() => { void h.result.current.run("withdraw", never); }); expect([h.result.current.busy, h.result.current.status]).toEqual(["withdraw", null]);
  });
  it("only the action that is out can end it", () => { const a = startOther("a")!; expect(startOther("b")).toBeNull(); a.end(); const b = startOther("b")!; a.end(); expect(renderHook(() => useOtherAction()).result.current?.name).toBe("b"); b.end(); });
});

it("a position NFT with an empty box: the button says Withdraw all", () => {
  const rec = Keypair.generate().publicKey, id = rec.toBase58();
  render(<PositionNftList connected data={{ held: [{ pos: { rec }, capital: 5n * U, lockedMargin: 0n, openTrades: 0 }], error: null, refresh: async () => {}, busy: null, status: null, actionError: null } as never} />);
  expect(screen.getByTestId(`nft-withdraw-${id}`).textContent).toBe("Withdraw all"); fireEvent.change(screen.getByTestId(`nft-withdraw-amount-${id}`), { target: { value: "3" } }); expect(screen.getByTestId(`nft-withdraw-${id}`).textContent).toBe("Withdraw");
});

describe("/create with an unfinished SOL launch while BTC is the fresh feed", () => {
  const panel = (usdc: bigint) => { L.pending = { inputs: { feed: { kind: "pyth", symbol: "SOL" }, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, done: [true, false], market: { publicKey: M } }; render(<CreateMarketPanel ctx={{ conn: {}, dep: { feedRelay: null } } as never} usdc={usdc} />); return screen.getByTestId("launcher-resume") as HTMLButtonElement; };
  it("the button and the line name SOL and the money it takes", () => { const b = panel(5000n * U); expect(b.textContent).toBe("Finish launch: SOL"); expect(b).toBeEnabled(); expect(screen.getByTestId("launcher-unfinished").textContent).toMatch(/^Your SOL launch is not finished\..*1,000 USDC of liquidity\.$/); });
  it("the wallet holds too little: the button is off", () => { const b = panel(100n * U); expect(b).toBeDisabled(); expect(screen.getByTestId("launcher-short")).toBeTruthy(); });
});
