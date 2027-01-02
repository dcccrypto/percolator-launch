// @vitest-environment happy-dom
/** the pool's figure for one side (seat-ticket/pool.ts) is the `room` the order box stops at (seat-ticket/order.ts) */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
import { poolSide } from "@/components/lean/addons/seat-ticket/pool";
import { useSeatOrder } from "@/components/lean/addons/seat-ticket/order";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, at = Keypair.generate().publicKey;
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 30n * U, roomSell: 70n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const desk = (lane: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 100_000n * U, minUsd: 5n * U, ...lane }, mayTrade: true, knows: true, myKey: null, busy: null, status: null }) as unknown as SeatDesk;
afterEach(() => { cleanup(); __forgetTypedForTest(); });

/** traders hold `long` and `short` contracts here, the pool the difference */
const holds = (long: bigint, short: bigint) => ({ limitsInput: { ...fixtureLimits, lpSigned: (short - long) * U, cfg: { ...fixtureLimits.cfg, rcLong: long * U, rcShort: short * U }, market: { ...fixtureLimits.market, oiLong: (long > short ? long : short) * U, oiShort: (long > short ? long : short) * U } } });
const CASES: [string, object, object][] = [
  ["the pool is the smaller", holds(60n, 10n), {}],
  ["the token's cap is the smaller, and a side has users", holds(40n, 10n), { capUsd: 5_000n * U }],
  ["the cap is used up", holds(10n, 10n), { capUsd: 1_000n * U }],
  ["the pool holds more of a side than the cap, traders nothing: no order fits there", holds(11n, 0n), { capUsd: 1_000n * U }],
  ["no cap in the lane: the token's own", { ...holds(5n, 0n), tokenPrice: { capUsd: 2_000n * U, price: P, ageSlots: 1n } }, { capUsd: undefined }],
  ["no cap anywhere", {}, { capUsd: undefined }],
  ["the servers' prices are off the mark", holds(5n, 5n), { prices: [P * 2n, P * 2n, P * 2n], capUsd: 3_000n * U }],
  ["the market's figures are not read", { limits: null, limitsInput: null }, { capUsd: undefined }],
];

describe("poolSide().room is the order box's room", () => {
  it.each(CASES)("%s", (_name, o, lane) => {
    const it0 = item(o), d = desk(lane);
    for (const buys of [true, false]) {
      const box = renderHook(() => useSeatOrder({ it: it0, d, buys }));
      expect(poolSide(it0, d.lane, buys).room).toBe(box.result.current.room);
      box.unmount();
    }
  });
  it("the cases are not all one figure: the sides differ, and the cap can take the room to nothing", () => {
    const room = (i: number) => [true, false].map((buys) => Number(poolSide(item(CASES[i]![1]), desk(CASES[i]![2]).lane, buys).room! / U));
    expect([0, 1, 2, 3, 6].map(room)).toEqual([[4_000, 9_000], [1_000, 4_000], [0, 0], [0, 0], [2_500, 2_500]]);
  });
});
