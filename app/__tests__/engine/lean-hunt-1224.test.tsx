// @vitest-environment happy-dom
/** The bug hunt of 24 Dec: slot time from the chain, an unfinished launch that names itself. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { __slotSecondsForTest, learnSlotSeconds, perEightHours, secondsOf, secsToSlots, slotSeconds, slotsToText } from "@/lib/engine/slot-time";

const w = vi.hoisted(() => ({ me: null as unknown }));
const U = 1_000_000n, one = Keypair.generate().publicKey;
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: Keypair.generate().publicKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  error: null, busy: false, status: null, pending: null as unknown, last: null, waiting: null, watchFeed: () => {}, launch: vi.fn(), resume: vi.fn(),
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
vi.mock("@/hooks/useWalletCompat", () => { const c = new Map<unknown, object>(); return { useWalletCompat: () => { if (!c.has(w.me)) c.set(w.me, { publicKey: w.me, connected: !!w.me, signTransaction: async (x: unknown) => x }); return c.get(w.me)!; }, useConnectionCompat: () => ({ connection: null }) }; });
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";

beforeEach(() => { w.me = one; });
afterEach(() => { cleanup(); vi.useRealTimers(); __forgetTypedForTest(); __slotSecondsForTest(); L.pending = null; L.launch.mockReset(); L.resume.mockReset(); });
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

const M = Keypair.generate().publicKey;

describe("/create with an unfinished SOL launch while BTC is the fresh feed", () => {
  const panel = (usdc: bigint) => { L.pending = { inputs: { feed: { kind: "pyth", symbol: "SOL" }, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, done: [true, false], market: { publicKey: M } }; render(<CreateMarketPanel ctx={{ conn: {}, dep: { feedRelay: null } } as never} usdc={usdc} />); return screen.getByTestId("launcher-resume") as HTMLButtonElement; };
  it("the button and the line name SOL and the money it takes", () => { const b = panel(5000n * U); expect(b.textContent).toBe("Finish launch: SOL"); expect(b).toBeEnabled(); expect(screen.getByTestId("launcher-unfinished").textContent).toMatch(/^Your SOL launch is not finished\..*1,000 USDC of liquidity\.$/); });
  it("the wallet holds too little: the button is off", () => { const b = panel(100n * U); expect(b).toBeDisabled(); expect(screen.getByTestId("launcher-short")).toBeTruthy(); });
});
