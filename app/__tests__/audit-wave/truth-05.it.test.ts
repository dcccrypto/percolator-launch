// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-05:
 * Open Interest is double-counted (2x) across `/markets`, `/`, `/analytics`, `/my-markets`
 * (`lib/engine/market-heads.ts:15` sums `oiLong + oiShort` when `percolator.so` keeps `oiLong == oiShort`
 * with the LP counterparty), AND `openInterestSides` (`components/lean/app/shared.tsx:76`, `MarketInfo.tsx:76`,
 * `LeanAnalytics.tsx:66-67`) reports `oiLong / oiShort` (always 50/50!) instead of `limits.usersLong / usersShort`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { openInterestNotional } from "@/lib/engine/market-heads";
import { openInterestSides } from "@/components/lean/app/shared";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const PRICE = 100n * U;

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function setupOneSidedShort() {
  const s = await realWorld("verified", PRICE);
  const { x, wallet, ctx } = s;
  // Single trader opens $100 SHORT (1.0 contract @ $100). Zero trader longs!
  await sitDown(s, 100n * U, 1n * U, false);
  const items = await readMarketItems(ctx, wallet.publicKey);
  const it = items.find((item) => item.address.equals(x.market))!;
  return { it };
}

describe.skipIf(!SDK)("aw-app-truth-1225-05: Open Interest 2x double-counted and L/S always 50/50", () => {
  it("REPRO: single $100 SHORT reports $200 OI and $100 L / $100 S", async () => {
    const { it } = await setupOneSidedShort();
    const uiTotalOi = openInterestNotional(it)!;
    const uiSides = openInterestSides(it)!;
    const realTraderLongUsd = (it.limits!.usersLong * it.markPrice) / 1_000_000n;
    const realTraderShortUsd = (it.limits!.usersShort * it.markPrice) / 1_000_000n;
    const realTotalOi = (it.limitsInput!.market.oiLong * it.markPrice) / 1_000_000n;

    console.log("REPRO-05:", {
      realTotalOi: realTotalOi.toString(),
      uiTotalOi: uiTotalOi.toString(),
      realTraderLongUsd: realTraderLongUsd.toString(),
      realTraderShortUsd: realTraderShortUsd.toString(),
      uiSidesLong: uiSides.long.toString(),
      uiSidesShort: uiSides.short.toString(),
    });

    // Ground truth on certified percolator.so:
    expect(realTotalOi).toBe(100n * U);
    expect(realTraderLongUsd).toBe(0n);
    expect(realTraderShortUsd).toBe(100n * U);

    // Current UI fails both: returns $200 total OI and $100 / $100 (50/50) sides!
    expect(uiTotalOi).toBe(100n * U);
    expect(uiSides.long).toBe(0n);
    expect(uiSides.short).toBe(100n * U);
  }, 60_000);

  it("CONTROL (passes with fix): one-side oiLong gives $100 OI and limits.usersLong/usersShort gives $0 / $100", async () => {
    const { it } = await setupOneSidedShort();
    const fixedTotalOi = (it.limitsInput!.market.oiLong * it.markPrice) / 1_000_000n;
    const fixedSides = {
      long: (it.limits!.usersLong * it.markPrice) / 1_000_000n,
      short: (it.limits!.usersShort * it.markPrice) / 1_000_000n,
    };
    expect(fixedTotalOi).toBe(100n * U);
    expect(fixedSides.long).toBe(0n);
    expect(fixedSides.short).toBe(100n * U);
  }, 60_000);
});
