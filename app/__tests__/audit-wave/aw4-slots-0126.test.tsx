// @vitest-environment happy-dom
/**
 * aw4-slots-0126-01 and -02: a slot is 216 ms on mainnet and 239 ms on devnet, not 400. The programs' limits stay what they are (slots, or seconds of the chain's clock); what the app
 * says about them, and when it offers a step that the program checks by its clock, follows the slot length of this network. 400 ms is the control.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { SeatMoney } from "@/components/lean/addons/SeatTicket";
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { useSlotSeconds } from "@/hooks/lean/useSlotSeconds";
import { __slotSecondsForTest, learnSlotSeconds, perEightHours, slotSeconds } from "@/lib/engine/slot-time";
import { poolLostLine } from "@/lib/engine/addons/views/quote";
import { feedCatchUp } from "@/lib/feeds/client";
import * as flow from "@/lib/engine/addons/token-launch/flow";
import * as words from "@/lib/engine/addons/seat/words";
import { waysOut, type Stand } from "@/lib/engine/addons/seat/way-out";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, at = Keypair.generate().publicKey, P = fixtureLimits.market.markPrice;
/** a line that was a constant and is made when it is said */
const said = (mod: object, ...names: string[]): string => { for (const n of names) if (n in mod) { const v = (mod as Record<string, unknown>)[n]; return typeof v === "function" ? (v as () => string)() : (v as string); } throw new Error(`no line ${names.join(" / ")}`); };
beforeEach(() => { acc.wallet = Keypair.generate().publicKey; });
afterEach(() => { cleanup(); __slotSecondsForTest(); vi.useRealTimers(); });

const TRUTH = [
  { ms: 216, days: "4", pool: "13 hours", catchUp: 5, feed: "32 s", ended: "16 min", empty: "32 s" },
  { ms: 239, days: "4", pool: "15 hours", catchUp: 5, feed: "36 s", ended: "18 min", empty: "36 s" },
  { ms: 400, days: "7", pool: "25 hours", catchUp: 8, feed: "60 s", ended: "30 min", empty: "60 s" },
];

describe.each(TRUTH)("-02 at $ms ms a slot, the waits are said as they are", (t) => {
  beforeEach(() => __slotSecondsForTest(t.ms / 1000));
  it("a trading key: 1,512,000 slots", () => {
    const item = { address: at, asset: "NEET", label: "NEET", markPrice: P, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, funding: { kind: "none" } } as unknown as MarketItem;
    const view = { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, ownSlot: 0n, askQty: 0n, keys: [], portfolio: at, seq: 1n }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } };
    const d = { view, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: null, minUsd: null }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, enter: async () => true, leave: async () => true } as unknown as SeatDesk;
    render(<SeatMoney it={item} d={d} />);
    fireEvent.change(screen.getByTestId("seat-amount"), { target: { value: "10" } });
    expect(screen.getByTestId("seat-deposit-allows").textContent).toContain(`to trade here for about ${t.days} days.`);
  });
  it("a pool that lost a fifth opens again after 216,000 slots", () => expect(poolLostLine(1_000n * U, 200n * U)).toContain(`in about ${t.pool}.`));
  it("a feed goes 10% of its price in 150 slots", () => {
    expect(feedCatchUp(100_000_000n, 200, -6)!.minutes).toBe(t.catchUp);
    render(<LaunchRisk />);
    expect(document.body.textContent).toContain(`at most 10% every ${t.feed}.`);
  });
  it("a launch without a price can be closed after 4,500 slots", () => expect(said(flow, "endedLine", "ENDED")).toContain(`after about ${t.ended}.`));
  it("an empty seat under the pool's close goes after 150 slots", () => expect(said(words, "laterEmpty", "LATER_EMPTY")).toContain(`in about ${t.empty},`));
});

describe.each([216, 239, 400])("-01 at %i ms a slot, a close is offered when the program's clock takes it", (ms) => {
  beforeEach(() => __slotSecondsForTest(ms / 1000));
  const asked = 10_000n;
  /** `secs` after the ask */
  const after = (secs: number, o: Partial<Stand> = {}) => waysOut({ seat: { asked: true, forced: false, askSlot: asked, ownSlot: asked, askQty: 1_000_000n }, slot: asked + BigInt(Math.floor((secs * 1000) / ms)), pyth: true, status: STATUS.ACTIVE, dead: null, listed: true, position: { closeSize: 1_000_000n }, owed: false, ...o }).steps;
  it("Pyth: finished from 12 s to 20 s, not offered before, not given up inside", () => {
    for (const s of [8, 11.5]) expect([s, after(s).includes("finish")]).toEqual([s, false]);
    for (const s of [13, 15, 19.5]) expect([s, after(s).includes("finish"), after(s).includes("again"), after(s).includes("cancel")]).toEqual([s, true, false, false]);
    expect(after(23)).toContain("again");
  });
  it("taken back only after the 20 s of the program's clock, with room for a clock that is behind", () => {
    for (const pyth of [true, false]) {
      expect(after(29, { pyth })).not.toContain("cancel");
      expect(after(31, { pyth })).toContain("cancel");
    }
    // nothing left to close: the money waits for the same moment ("from half a minute after you asked")
    expect(after(29, { position: null })).toEqual([]);
    expect(after(31, { position: null })).toEqual(["take"]);
  });
});

describe("-02: one refused read does not keep 400 ms", () => {
  const samples = [{ numSlots: 251, samplePeriodSecs: 60 }];
  const flaky = () => { let n = 0; return { calls: () => n, conn: { getRecentPerformanceSamples: async () => { if (++n === 1) throw new Error("429 Too Many Requests"); return samples; } } as never }; };
  it("the next ask reads again", async () => {
    const f = flaky();
    await learnSlotSeconds(f.conn, 1_000_000); expect(slotSeconds()).toBe(0.4);
    await learnSlotSeconds(f.conn, 1_010_000); expect(slotSeconds()).toBe(0.239);
    expect(perEightHours(10_000n)).toBeGreaterThan(16_000n);
    await learnSlotSeconds(f.conn, 1_020_000); expect(f.calls()).toBe(2); // known: not asked again for half an hour
  });
  it("and somebody does ask: the page tries again by itself", async () => {
    vi.useFakeTimers();
    const f = flaky(), Page = () => <p data-testid="s">{useSlotSeconds(f.conn)}</p>;
    render(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("s").textContent).toBe("0.4");
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(screen.getByTestId("s").textContent).toBe("0.239");
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(f.calls()).toBe(2);
  });
});
