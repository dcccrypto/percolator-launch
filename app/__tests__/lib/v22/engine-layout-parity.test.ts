// @vitest-environment node
/**
 * v22dev item 13 (prep): the app's hand-pinned v2.2 offsets must equal the wrapper's layout.
 *
 * lib/v22/engine-layout.snapshot.json is generated from the wrapper source by scripts/v22-layout-snapshot/snapshot.mjs
 * (repr(C) layout + the source's own size_of / offset_of asserts re-checked). Re-point after the RC freeze: regenerate
 * the snapshot from the RC wrapper, and every pin below that moved goes red here, before a first trade does.
 */
import { describe, it, expect } from "vitest";
import snapshot from "@/lib/v22/engine-layout.snapshot.json";
import { OP_NEXT_PORTFOLIO_ID } from "@/lib/first-trade";
import { LAYOUT_V22 } from "@/lib/v22/sdk/layout";
import { HEADER_LEN, MARKET_GROUP_OFF, ASSET_WRAPPER_LEN } from "@/lib/limits/constants";
// @ts-expect-error plain ESM script, no types
import { snapshotFromSource } from "../../../scripts/v22-layout-snapshot/parse.mjs";

const C = snapshot.consts;
const F = snapshot.fields;

describe("app pins == wrapper layout (snapshot: " + snapshot.source + ")", () => {
  it("the snapshot re-checked the source's own asserts", () => {
    expect(snapshot.selfChecksPassed).toBeGreaterThan(0);
    expect(snapshot.sizes.AssetOracleProfileV16).toBe(C.ASSET_ORACLE_PROFILE_LEN);
  });
  it("first trade: OP_NEXT_PORTFOLIO_ID (lib/first-trade.ts) is offset_of!(AssetOracleProfileV16, next_portfolio_id)", () => {
    expect(OP_NEXT_PORTFOLIO_ID).toBe(F["AssetOracleProfileV16.next_portfolio_id"]);
    // the profile opens the asset wrapper slot, so the wrapper-slot offset of the counter is the profile offset
    expect(LAYOUT_V22.wrapperSlot.oracleProfile).toBe(0);
    expect(OP_NEXT_PORTFOLIO_ID + 8).toBeLessThanOrEqual(C.ASSET_ORACLE_PROFILE_LEN);
  });
  it("LAYOUT_V22 (lib/v22/sdk/layout.ts) header / config / group / wrapper slot / portfolio length", () => {
    expect(LAYOUT_V22.headerLen).toBe(C.HEADER_LEN);
    expect(LAYOUT_V22.wrapperConfigLen).toBe(C.WRAPPER_CONFIG_LEN);
    expect(LAYOUT_V22.marketGroupOff).toBe(C.MARKET_GROUP_OFF);
    expect(LAYOUT_V22.wrapperSlotLen).toBe(C.ASSET_ORACLE_WRAPPER_LEN);
    expect(LAYOUT_V22.portfolio.accountLen).toBe(C.PORTFOLIO_ACCOUNT_LEN);
  });
  it("lot_exp / p4_flags live in the profile's _padding0[0..2]", () => {
    expect(LAYOUT_V22.wrapperSlot.profileLotExp).toBe(F["AssetOracleProfileV16._padding0"]);
    expect(LAYOUT_V22.wrapperSlot.profileP4Flags).toBe(F["AssetOracleProfileV16._padding0"] + 1);
  });
  it("lib/limits/constants.ts (used by NEXT_PORTFOLIO_ID_OFF) agrees", () => {
    expect(HEADER_LEN).toBe(C.HEADER_LEN);
    expect(MARKET_GROUP_OFF).toBe(C.MARKET_GROUP_OFF);
    expect(ASSET_WRAPPER_LEN).toBe(C.ASSET_ORACLE_WRAPPER_LEN);
  });
});

describe("the layout reader (scripts/v22-layout-snapshot/parse.mjs)", () => {
  const SRC = `
    pub const A: usize = 16;
    pub const B: usize = A * 2 + 4;
    pub const N: usize = 3;
    pub const S_LEN: usize = size_of::<S>();
    pub const NEEDS_ENGINE: usize = size_of::<EngineThing>();
    const _PIN: () = assert!(NEEDS_ENGINE == 999);
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct S {
        pub a: u8,
        pub wide: u128,
        pub arr: [[u8; 2]; N],
        pub tail: u32,
    }
    #[repr(C)]
    pub struct HasNested {
        pub x: u8,
        pub inner: EngineThing,
    }
    const _: () = assert!(core::mem::size_of::<S>() == 48);
    const _: () = assert!(core::mem::offset_of!(S, tail) == 36);
    const _: () = assert!(core::mem::offset_of!(S, wide) == 8);
  `;
  const want = { consts: ["B", "S_LEN", "NEEDS_ENGINE"], fields: ["S.wide", "S.arr", "S.tail", "HasNested.x"], structs: ["S"] };

  it("repr(C): u128 aligns to 16, nested const-length arrays, size rounded to alignment; consts evaluated", () => {
    const r = snapshotFromSource(SRC, want);
    expect(r.consts.B).toBe(36);
    expect(r.fields["S.wide"]).toBe(16);
    expect(r.fields["S.arr"]).toBe(32);
    expect(r.fields["S.tail"]).toBe(40);
    expect(r.sizes.S).toBe(48);
    expect(r.consts.S_LEN).toBe(48);
  });
  it("a const that needs engine types falls back to the source's literal assert", () => {
    const r = snapshotFromSource(SRC, want);
    expect(r.consts.NEEDS_ENGINE).toBe(999);
    expect(r.constSource.NEEDS_ENGINE).toBe("asserted");
  });
  it("NEGATIVE CONTROL: a struct with an unknown field type is UNRESOLVED, never guessed", () => {
    const r = snapshotFromSource(SRC, want);
    expect(r.unresolved).toContain("HasNested.x");
  });
  it("NEGATIVE CONTROL: a source assert that disagrees with the computed layout is reported", () => {
    const r = snapshotFromSource(SRC, want);
    const byCheck = Object.fromEntries(r.selfChecks.map((c: { check: string; ok: boolean }) => [c.check, c.ok]));
    expect(byCheck["size_of::<S>() == 48"]).toBe(true);
    expect(byCheck["offset_of!(S, tail) == 36"]).toBe(false); // the fixture's deliberately wrong pin (real: 40)
    expect(byCheck["offset_of!(S, wide) == 8"]).toBe(false);
  });
});
