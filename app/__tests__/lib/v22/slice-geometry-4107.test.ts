// @vitest-environment node
/**
 * Sliced market reads must length-tile live 4059 B as variant B and default 4107 as D.
 * A 1400 / 1398 prefix tiles no whole slot and must fail closed, not be guessed as D (or as B).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LAYOUT_V22, LAYOUT_V22_VARIANT_B, resolveMarketGeometry, UnknownLayoutError, WRAPPER_ACCOUNT_MAGIC } from "@/lib/v22/sdk/layout";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { LIFECYCLE_SLICE_LEN, decodeMarketLifecycleFields } from "@/lib/v22/market-lifecycle";
import { MARKET_MODE_SLICE_LEN, readMarketForHoldings } from "@/lib/v22/retired-holdings";
import { decodeResolvedMarket } from "@/lib/limits/decode";

__setDevnetV22ForTest(true);
afterAll(() => __setDevnetV22ForTest(null));

const load = (rel: string): Uint8Array =>
  new Uint8Array(Buffer.from((JSON.parse(readFileSync(path.join(__dirname, "../../fixtures", rel), "utf8")) as { data: string }).data, "base64"));

function synthD(mode: number, currentSlot = 7n): Uint8Array {
  const len = LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.assetSlotStride;
  const d = new Uint8Array(len);
  new DataView(d.buffer).setBigUint64(0, WRAPPER_ACCOUNT_MAGIC, true);
  d[8] = 19;
  d[9] = 0;
  d[10] = 1; // KIND_MARKET
  const g = LAYOUT_V22.marketGroupOff;
  d[g + LAYOUT_V22.group.mode] = mode;
  new DataView(d.buffer).setBigUint64(g + LAYOUT_V22.group.currentSlot, currentSlot, true);
  return d;
}

describe("cap-1 slices length-tile B vs D; short prefixes fail closed", () => {
  it("slice lengths are the longest cap-1 market (4107), not the group-header end (1398 / 1400)", () => {
    expect(LIFECYCLE_SLICE_LEN).toBe(4107);
    expect(MARKET_MODE_SLICE_LEN).toBe(4107);
    expect(LIFECYCLE_SLICE_LEN).toBe(
      LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.assetSlotStride,
    );
  });

  it("a live 4059 B capture through a 4107 dataSlice (RPC returns 4059) keeps B mode and currentSlot", () => {
    const full = load("v22-growth/chillhouse-t.market.json");
    expect(full.length).toBe(4059);
    const slice = full.slice(0, Math.min(MARKET_MODE_SLICE_LEN, full.length));
    expect(slice.length).toBe(4059);
    expect(resolveMarketGeometry(slice, { parser: "t", strictLength: false }).layout).toBe(LAYOUT_V22_VARIANT_B);
    expect(decodeMarketLifecycleFields(slice)?.mode).toBe(decodeMarketLifecycleFields(full)?.mode);
    expect(readMarketForHoldings(slice)?.currentSlot).toBe(readMarketForHoldings(full)?.currentSlot);
    expect(readMarketForHoldings(slice)?.currentSlot).toBe(512014512n);
  });

  it("a 1400 / 1398 prefix of that B capture does not decode (no silent D)", () => {
    const full = load("v22-growth/chillhouse-t.market.json");
    expect(decodeMarketLifecycleFields(full.slice(0, 1398))).toBeNull();
    expect(readMarketForHoldings(full.slice(0, 1400))).toBeNull();
    expect(decodeResolvedMarket(full.slice(0, 1400))).toBeNull();
    expect(() => resolveMarketGeometry(full.slice(0, 1400), { parser: "t" })).toThrow(UnknownLayoutError);
  });

  it("a 4107 D market with mode 1 decodes as D from the cap-1 slice, not from a 1398 prefix", () => {
    const d = synthD(1, 42n);
    expect(d.length).toBe(4107);
    expect(resolveMarketGeometry(d, { parser: "t", strictLength: false }).layout).toBe(LAYOUT_V22);
    expect(decodeMarketLifecycleFields(d)?.mode).toBe(1);
    expect(decodeMarketLifecycleFields(d.slice(0, LIFECYCLE_SLICE_LEN))?.mode).toBe(1);
    expect(decodeMarketLifecycleFields(d.slice(0, 1398))).toBeNull();
    expect(readMarketForHoldings(d.slice(0, MARKET_MODE_SLICE_LEN))?.mode).toBe(1);
    expect(readMarketForHoldings(d.slice(0, 1400))).toBeNull();
  });
});
