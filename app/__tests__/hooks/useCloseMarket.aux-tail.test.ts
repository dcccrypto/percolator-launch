// @vitest-environment node
/**
 * prog #816 (6814fad9): CloseSlab closes the market's aux PDAs (InsuranceUnits, LP-vault registry, CreatorFeePayee)
 * and refuses Custom 137 CloseSlabAuxRentOpen while one recorded in asset 0's marker (profile `_padding2`) is missing.
 * useCloseMarket appends the tail via `closeSlabAuxTail` (lib/v22/sdk/close-slab-aux-v22 port of the SDK helper):
 * positional optionals first (primary mint, native escheat ATA), then the aux PDAs in the program's order.
 */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { deriveLpVaultRegistry } from "@percolatorct/sdk";
import { closeSlabAuxTail, CLOSE_AUX_RENT_COPY, CLOSE_AUX_RENT_REFUSED_COPY } from "@/hooks/useCloseMarket";
import { parseAssetOracleProfileV17 } from "@/lib/v22/sdk/slab";
import { V22_ERROR_CODE_MAP } from "@/lib/v22/error-copy";
import { v22WrapperMessage } from "@/lib/v22/error-message";
import { LAYOUT_V22, deriveInsuranceUnitsV22, PERCOLATOR_ERRORS_V22 } from "@/lib/v22/sdk";
import { AUX_RENT_MARKER_PROFILE_OFF_V22, readAuxRentMarkerV22 } from "@/lib/v22/sdk/close-slab-aux-v22";
import { WRAPPER_ERR_V22 } from "@/lib/v22/wrapper-errors";
import { syntheticMarket } from "../lib/v22/_stamp";

const pk = () => Keypair.generate().publicKey;
const NATIVE = new PublicKey("So11111111111111111111111111111111111111112");

function market(marker: number[], slots = 2, insuranceAuthority?: PublicKey): Uint8Array {
  const L = LAYOUT_V22;
  const d = syntheticMarket(L, slots);
  const prof = L.marketGroupOff + L.marketGroupLen + L.wrapperSlot.oracleProfile;
  d.set(marker, prof + AUX_RENT_MARKER_PROFILE_OFF_V22);
  if (insuranceAuthority) {
    // Fixture write at the struct offset; the parser read-back below pins it, and the hook itself reads via the parser.
    d.set(insuranceAuthority.toBytes(), prof + 24);
    expect(parseAssetOracleProfileV17(d, prof).insuranceAuthority.toBase58()).toBe(insuranceAuthority.toBase58());
  }
  return d;
}
const cfpPda = (programId: PublicKey, mkt: PublicKey, i: number) => {
  const idx = new Uint8Array(2);
  new DataView(idx.buffer).setUint16(0, i, true);
  return PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), mkt.toBuffer(), Buffer.from(idx)], programId)[0];
};

describe("closeSlabAuxTail", () => {
  const programId = pk(), slab = pk(), mint = pk();
  it("aux-free market: only the primary mint at [6] (residue burn), no RPC", async () => {
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn() };
    const t = (await closeSlabAuxTail(conn as never, programId, slab, market([0, 0, 0, 0, 0, 0, 0, 0]), mint)) as { pubkey: PublicKey; isWritable: boolean; isSigner: boolean }[];
    expect(t.map((k) => k.pubkey.toBase58())).toEqual([mint.toBase58()]);
    expect(t[0]!.isWritable && !t[0]!.isSigner).toBe(true);
    expect(conn.getMultipleAccountsInfo).not.toHaveBeenCalled();
    expect(conn.getAccountInfo).not.toHaveBeenCalled();
  });
  it("ins + registry + one CFP: [mint, ins, registry, cfp(1)], all writable, mint first", async () => {
    const conn = {
      getAccountInfo: vi.fn(),
      getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map((_, i) => (i === 1 ? { owner: programId, lamports: 9, data: Buffer.alloc(0), executable: false } : null))),
    };
    const t = await closeSlabAuxTail(conn as never, programId, slab, market([3, 1, 0, 0, 0, 0, 0, 0]), mint);
    expect(t).not.toBe("missing");
    const keys = (t as { pubkey: PublicKey; isWritable: boolean; isSigner: boolean }[]);
    expect(keys.map((k) => k.pubkey.toBase58())).toEqual(
      [mint, deriveInsuranceUnitsV22(programId, slab)[0], deriveLpVaultRegistry(programId, slab)[0], cfpPda(programId, slab, 1)].map((k) => k.toBase58()),
    );
    expect(keys.every((k) => k.isWritable && !k.isSigner)).toBe(true);
  });
  it("native mint: the insurance authority's wSOL ATA rides at [7] before the aux PDAs", async () => {
    const ia = pk();
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn() };
    const t = (await closeSlabAuxTail(conn as never, programId, slab, market([2, 0, 0, 0, 0, 0, 0, 0], 1, ia), NATIVE)) as { pubkey: PublicKey }[];
    expect(t.map((k) => k.pubkey.toBase58())).toEqual(
      [NATIVE, getAssociatedTokenAddressSync(NATIVE, ia, true), deriveLpVaultRegistry(programId, slab)[0]].map((k) => k.toBase58()),
    );
  });
  it("a recorded CreatorFeePayee that cannot be found -> 'missing' (refused before signing)", async () => {
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map(() => null)) };
    expect(await closeSlabAuxTail(conn as never, programId, slab, market([0, 1, 0, 0, 0, 0, 0, 0]), mint)).toBe("missing");
  });
  it("aux-free native market: mint + the insurance authority's wSOL ATA (residue escheat), nothing else", async () => {
    const ia = pk();
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn() };
    const t = (await closeSlabAuxTail(conn as never, programId, slab, market([0, 0, 0, 0, 0, 0, 0, 0], 1, ia), NATIVE)) as { pubkey: PublicKey }[];
    expect(t.map((k) => k.pubkey.toBase58())).toEqual([NATIVE, getAssociatedTokenAddressSync(NATIVE, ia, true)].map((k) => k.toBase58()));
  });
  it("NEGATIVE CONTROL: the escheat ATA follows the parsed insurance_authority and nothing else in the profile", async () => {
    const ia = pk(), other = pk();
    const d = market([0, 0, 0, 0, 0, 0, 0, 0], 1, ia);
    const prof = LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.wrapperSlot.oracleProfile;
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn() };
    // Scribble every profile byte except insurance_authority and the aux-rent marker: the ATA must not move.
    for (let i = 0; i < AUX_RENT_MARKER_PROFILE_OFF_V22; i++) if (i < 24 || i >= 56) d[prof + i] = 0xab;
    const t1 = (await closeSlabAuxTail(conn as never, programId, slab, d, NATIVE)) as { pubkey: PublicKey }[];
    expect(t1[1]!.pubkey.toBase58()).toBe(getAssociatedTokenAddressSync(NATIVE, ia, true).toBase58());
    // Change insurance_authority itself: the ATA must follow it.
    d.set(other.toBytes(), prof + 24);
    const t2 = (await closeSlabAuxTail(conn as never, programId, slab, d, NATIVE)) as { pubkey: PublicKey }[];
    expect(t2[1]!.pubkey.toBase58()).toBe(getAssociatedTokenAddressSync(NATIVE, other, true).toBase58());
  });
  it("unreadable market bytes -> mint only, no aux PDAs (the program's 137 is then mapped by the catch)", async () => {
    const conn = { getAccountInfo: vi.fn(), getMultipleAccountsInfo: vi.fn() };
    const t = (await closeSlabAuxTail(conn as never, programId, slab, new Uint8Array(40), mint)) as { pubkey: PublicKey }[];
    expect(t.map((k) => k.pubkey.toBase58())).toEqual([mint.toBase58()]);
  });
  it("NEGATIVE CONTROL: the marker is read at asset 0 profile +488 only", () => {
    const d = market([0, 0, 0, 0, 0, 0, 0, 0]);
    d[LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.wrapperSlot.oracleProfile + 487] = 3;
    expect(readAuxRentMarkerV22(d)).toEqual({ insUnitsOpen: false, lpVaultRegistryOpen: false, creatorFeePayeeOpen: 0 });
  });
});

describe("error 137", () => {
  it("is CloseSlabAuxRentOpen in the v2.2 tables, with plain copy", () => {
    expect(WRAPPER_ERR_V22.CloseSlabAuxRentOpen).toBe(137);
    expect(PERCOLATOR_ERRORS_V22[137]?.name).toBe("CloseSlabAuxRentOpen");
    expect(CLOSE_AUX_RENT_COPY).toMatch(/Nothing was sent/);
    expect(CLOSE_AUX_RENT_COPY).not.toMatch(/0x89|137|PDA/);
  });
  it("after-send / generic lookups never claim nothing was sent, and mention the fee and earlier steps", () => {
    for (const c of [CLOSE_AUX_RENT_REFUSED_COPY, V22_ERROR_CODE_MAP[137]!, (v22WrapperMessage(137, { surface: "any" } as never, ((_k: string, _v: string, _t: string, body: string) => ({ body })) as never) as unknown as { body: string }).body]) {
      expect(c).not.toMatch(/Nothing was sent/i);
      expect(c).toMatch(/fee was paid/);
      expect(c).toMatch(/earlier steps/);
      expect(c).not.toMatch(/0x89|137|PDA/);
    }
    expect(CLOSE_AUX_RENT_REFUSED_COPY).not.toBe(CLOSE_AUX_RENT_COPY);
  });
});
