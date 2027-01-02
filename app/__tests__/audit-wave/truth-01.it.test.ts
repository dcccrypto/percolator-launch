// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-01:
 * `withLiveSeats` (`lib/engine/addons/seat/live.ts:52-74`) updates `seat` and `limitsInput` from the 5 s
 * `readSeatView`/`tellPool` poll WITHOUT updating `it.markPrice` (or `it.coreState`), leaving `it.markPrice`
 * stale for 30–60 s while live price and chain mark have moved.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { limitsOfSeat, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { withLiveSeats, tellSeat, tellPool, liveSeats, seatKey } from "@/lib/engine/addons/seat/live";
import { basePrice, tooFarApart } from "@/lib/engine/addons/seat/servers";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const PRICE = 100n * U;

function stepUserPrice(s: Awaited<ReturnType<typeof realWorld>>, target: bigint) {
  const { w, x, desk } = s;
  for (let i = 0; i < 80; i++) {
    const cur = w.market(x.market).markPrice;
    if (cur === target) break;
    const step = (cur * 80n) / 10_000n || 1n;
    const next = target > cur ? (cur + step > target ? target : cur + step) : (cur - step < target ? target : cur - step);
    w.warp(30n); w.post(x, next); w.crank(x); desk.price = next;
  }
}

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function setupMovedMark() {
  const s = await realWorld("user", PRICE);
  const { w, x, wallet, ctx } = s;
  const me = wallet.publicKey;
  await sitDown(s, 500n * U, 1n * U, true);

  // 1) Initial 30 s market list read at $100.00
  const listBefore = await readMarketItems(ctx, me);
  const itemBefore = listBefore.find((it) => it.address.equals(x.market))!;
  expect(itemBefore.markPrice).toBe(100n * U);

  // 2) Real chain mark moves +5% to $105.00 via PushFeed + FeedRelay cranks
  stepUserPrice(s, 105n * U);
  const onChainMark = w.market(x.market).markPrice;
  expect(onChainMark).toBe(105n * U);

  // 3) 5 s single-seat poll reads new chain state ($105.00) and calls tellSeat + tellPool
  const k = seatKey(x.keys.cfg, me);
  const freshView = (await readSeatView(ctx, x.keys, me, undefined, (pr) => tellPool(k, limitsOfSeat(ctx, pr))))!;
  tellSeat(k, freshView);

  // 4) Page merges live seat/pool into the 30 s list via withLiveSeats
  const merged = withLiveSeats(listBefore, me, liveSeats())!;
  const updated = merged.find((it) => it.address.equals(x.market))!;
  const livePrices = [onChainMark, onChainMark, onChainMark];
  return { updated, onChainMark, livePrices };
}

describe.skipIf(!SDK)("aw-app-truth-1225-01: withLiveSeats leaves it.markPrice stale after 5s poll", () => {
  it("REPRO: withLiveSeats must propagate newer chain markPrice", async () => {
    const { updated, onChainMark, livePrices } = await setupMovedMark();
    // Proof the 5 s poll DOES hold the new $105 mark inside seat & limitsInput:
    expect(updated.seat!.core!.market.markPrice).toBe(onChainMark);
    expect(updated.limitsInput!.market.markPrice).toBe(onChainMark);

    const apartBlocked = tooFarApart(livePrices, updated.markPrice, updated.limits!.spreadBps);
    const sellQuoteBase = basePrice(livePrices, updated.markPrice, false);
    console.log("REPRO-01:", {
      onChainMark: onChainMark.toString(),
      itMarkPrice: updated.markPrice.toString(),
      apartBlocked,
      sellQuoteBase: sellQuoteBase.toString(),
    });

    // All three fail on current code because updated.markPrice stays 100_000_000n:
    expect(updated.markPrice).toBe(onChainMark);
    expect(apartBlocked).toBe(false);
    expect(sellQuoteBase).toBe(onChainMark);
  }, 60_000);

  it("CONTROL (passes with fix): syncing markPrice from limitsInput/seat clears APART block & fixes sell quote", async () => {
    const { updated, onChainMark, livePrices } = await setupMovedMark();
    const fixed = { ...updated, markPrice: updated.limitsInput!.market.markPrice };
    expect(fixed.markPrice).toBe(onChainMark);
    expect(tooFarApart(livePrices, fixed.markPrice, fixed.limits!.spreadBps)).toBe(false);
    expect(basePrice(livePrices, fixed.markPrice, false)).toBe(onChainMark);
  }, 60_000);
});
