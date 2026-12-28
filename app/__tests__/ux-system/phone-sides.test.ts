/** The two buttons of the phone: grey only when a press could open nothing, and then with the true reason. */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { poolSide } from "@/components/lean/addons/seat-ticket/pool";
import { sideShut } from "@/components/lean/app/terminal/Phone";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, market = (o: object = {}) => ({ address: PublicKey.default, markPrice: P, bySeat: true, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), ...o }) as unknown as MarketItem;
const lane = (o: object = {}) => ({ prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U, ...o });
describe("a side on the phone", () => {
  it("is open while there is room for the smallest order", () => { expect(poolSide(market(), lane(), true).room! > 5n * U).toBe(true); expect([true, false].map((b) => sideShut(market(), lane(), b, undefined))).toEqual([null, null]); });
  it("is full below the smallest order, and never for whoever closes with it", () => {
    const small = lane({ capUsd: U });
    expect([true, false].map((b) => sideShut(market(), small, b, undefined))).toEqual(["Long is full", "Short is full"]);
    expect([sideShut(market(), small, false, "long"), sideShut(market(), small, true, "long"), sideShut(market(), small, true, "short")]).toEqual([null, "Long is full", null]);
  });
  it("says that the price is missing, not that it is full, where there is none", () => { expect(sideShut(market({ markPrice: 0n }), lane({ prices: [] }), true, undefined)).toBe("No price yet"); });
});
