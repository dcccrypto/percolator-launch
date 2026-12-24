/*
 * LOCAL ADAPTER PORT, not original code: verbatim from percolator-sdk fix/v22-d5d3ee7-sdk-closeslab-aux @ e641fc5 (sdk 9.0.0-candidate,
 * NOT published), src/solana/close-slab-aux-v22.ts, minus `buildCloseLpVaultIxV22` (the app sends no tag 80). Only the imports are
 * retargeted (the installed @percolatorct/sdk 8.0.0, the sibling v22 ports) and `deriveCreatorFeePayeeV22` is inlined verbatim.
 * Delete when @percolatorct/sdk >= 9.0.0 ships. Do not edit here; fix upstream in percolator-sdk.
 */
/**
 * prog #816 (merged 6814fad9, sync-1ec11db F1): CloseSlab closes the market's aux PDAs and refuses with
 * `CloseSlabAuxRentOpen` (Custom 137) while one that the market recorded is still open and was not passed.
 *
 * The record is the "aux-rent marker" in ASSET 0's `AssetOracleProfileV16._padding2` (profile bytes 488..496):
 *   - byte 0 bit 0: an InsuranceUnits PDA `["ins_units", market]` exists (tag 116);
 *   - byte 0 bit 1: an LP-vault registry PDA `["lp_vault", market]` exists (tag 74; tag 80 clears it when it gets the
 *     market writable);
 *   - bytes 1..5: u32 LE count of CreatorFeePayee PDAs `["creator_fee_payee", market, u16 LE asset]` (tag 125);
 *   - bytes 5..8: zero.
 *
 * Account order (`handle_close_slab`): the six fixed accounts, then the POSITIONAL optionals (secondary vault + dest at
 * [6], [7] when the market has a secondary mint; then the primary mint and, for a native mint, the residue escheat
 * destination at [6]/[7] or [8]/[9] when unbudgeted residue is retired), and only then the aux tail. The aux loop
 * itself accepts its accounts in any order after [6], but the positional reads come first, so the tail must go last.
 *
 * Rules mirrored from `close_slab_close_aux_pdas` (v16_program.rs, 6814fad9):
 *   - InsuranceUnits / registry are matched by their DERIVED address. A program-owned account is drained to the closer;
 *     an address the program does not own (never created, or closed by tag 80 with a read-only market) counts as
 *     closed. Either way the ADDRESS must be in the tail while the marker bit is set.
 *   - A stake-bound market keeps its InsuranceUnits ledger (the stake program reads it after CloseSlab); the program
 *     ignores the bit there, so passing the address is harmless.
 *   - Each CreatorFeePayee is a program-owned, funded, kind-19 record for this market; passing a missing one is
 *     ignored, so the helper passes only the ones that exist, to keep the transaction small.
 *   - Every aux account is writable (the drain moves lamports and zeroes data).
 *
 * @module close-slab-aux-v22
 */
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo, AccountMeta, Commitment, Connection } from "@solana/web3.js";
import { deriveLpVaultRegistry } from "@percolatorct/sdk";
import { resolveMarketGeometry } from "./layout";
import { deriveInsuranceUnitsV22 } from "./v22-wire";

// percolator-sdk src/abi/creator-fee-payee-v22.ts `deriveCreatorFeePayeeV22` (that module is not vendored here):
// `["creator_fee_payee", market, u16 LE asset_index]` under the wrapper (prog creator_fee_payee_v22::CREATOR_FEE_PAYEE_SEED).
function deriveCreatorFeePayeeV22(programId: PublicKey, market: PublicKey, assetIndex: number): [PublicKey, number] {
  const idx = new Uint8Array(2);
  new DataView(idx.buffer).setUint16(0, assetIndex, true);
  return PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), market.toBuffer(), Buffer.from(idx)], programId);
}

/** Byte offset of `_padding2` (the aux-rent marker) inside `AssetOracleProfileV16`. */
export const AUX_RENT_MARKER_PROFILE_OFF_V22 = 488;
/** `_padding2[0]` bit: an InsuranceUnits PDA is open. */
export const AUX_RENT_INS_UNITS_BIT_V22 = 1 << 0;
/** `_padding2[0]` bit: an LP-vault registry PDA is open. */
export const AUX_RENT_LP_VAULT_REGISTRY_BIT_V22 = 1 << 1;
/** Wrapper error raised while a recorded aux PDA is open and was not passed to CloseSlab. */
export const CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22 = 137;

/** The decoded aux-rent marker (prog `state::AuxRentMarker`). */
export interface AuxRentMarkerV22 {
  insUnitsOpen: boolean;
  lpVaultRegistryOpen: boolean;
  /** CreatorFeePayee PDAs created and not yet closed. */
  creatorFeePayeeOpen: number;
}

/**
 * Decode the 8 marker bytes (`_padding2`). Mirrors `state::aux_rent_marker`; reserved bits are not validated here
 * (the program validates them on every profile write).
 *
 * @param b  The 8 bytes of `_padding2`.
 * @returns The marker.
 * @throws If `b` is not 8 bytes.
 * @example
 * ```ts
 * decodeAuxRentMarkerV22(new Uint8Array([3, 2, 0, 0, 0, 0, 0, 0])); // { insUnitsOpen: true, lpVaultRegistryOpen: true, creatorFeePayeeOpen: 2 }
 * ```
 */
export function decodeAuxRentMarkerV22(b: Uint8Array): AuxRentMarkerV22 {
  if (b.length !== 8) throw new Error(`decodeAuxRentMarkerV22: need 8 bytes, got ${b.length}`);
  return {
    insUnitsOpen: (b[0] & AUX_RENT_INS_UNITS_BIT_V22) !== 0,
    lpVaultRegistryOpen: (b[0] & AUX_RENT_LP_VAULT_REGISTRY_BIT_V22) !== 0,
    creatorFeePayeeOpen: new DataView(b.buffer, b.byteOffset + 1, 4).getUint32(0, true),
  };
}

/**
 * True when the marker records nothing open (fresh market without aux PDAs, or any pre-#816 market).
 *
 * @param m  The marker.
 * @returns `true` if CloseSlab needs no aux tail.
 * @example
 * ```ts
 * if (isAuxRentMarkerEmptyV22(readAuxRentMarkerV22(data))) { ... }
 * ```
 */
export function isAuxRentMarkerEmptyV22(m: AuxRentMarkerV22): boolean {
  return !m.insUnitsOpen && !m.lpVaultRegistryOpen && m.creatorFeePayeeOpen === 0;
}

/**
 * Read the aux-rent marker from a market account (asset 0's profile; other assets' copies are never read).
 *
 * @param marketData  Raw market account bytes.
 * @returns The marker.
 * @throws UnknownLayoutError if the account is not a known market layout, or Error if it has no asset slot.
 * @example
 * ```ts
 * const m = readAuxRentMarkerV22(info.data);
 * ```
 */
export function readAuxRentMarkerV22(marketData: Uint8Array): AuxRentMarkerV22 {
  const g = resolveMarketGeometry(marketData, { parser: "readAuxRentMarkerV22", strictLength: false });
  if (g.slotCount < 1) throw new Error("readAuxRentMarkerV22: market has no asset slot");
  const off = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + AUX_RENT_MARKER_PROFILE_OFF_V22;
  return decodeAuxRentMarkerV22(marketData.subarray(off, off + 8));
}

/**
 * Every DERIVED address CloseSlab may close, in `state::close_slab_aux_accounts` order: InsuranceUnits, LP-vault
 * registry, then the CreatorFeePayee PDA of each configured asset (index 0..slots). Safe to pass all of them (missing
 * ones are ignored on chain), but large markets should use {@link selectCloseSlabAuxTailV22} instead.
 *
 * @param programId   Wrapper program id.
 * @param market      Market account.
 * @param marketData  Raw market account bytes (for the configured slot count).
 * @returns Ordered addresses.
 * @example
 * ```ts
 * const all = closeSlabAuxAccountsV22(programId, market, info.data);
 * ```
 */
export function closeSlabAuxAccountsV22(programId: PublicKey, market: PublicKey, marketData: Uint8Array): PublicKey[] {
  const g = resolveMarketGeometry(marketData, { parser: "closeSlabAuxAccountsV22", strictLength: false });
  const out = [deriveInsuranceUnitsV22(programId, market)[0], deriveLpVaultRegistry(programId, market)[0]];
  for (let i = 0; i < Math.min(g.slotCount, 0xffff); i++) out.push(deriveCreatorFeePayeeV22(programId, market, i)[0]);
  return out;
}

/** Result of {@link selectCloseSlabAuxTailV22}. */
export interface CloseSlabAuxTailV22 {
  /** Writable metas to append AFTER every positional CloseSlab account. */
  metas: AccountMeta[];
  marker: AuxRentMarkerV22;
  /**
   * Recorded CreatorFeePayee PDAs that were not found live (marker count minus found). Non-zero means CloseSlab will
   * refuse 137; it should not happen on a market created by #816 or later.
   */
  missingCreatorFeePayees: number;
}

/** Minimal view of an account for {@link selectCloseSlabAuxTailV22} (null = does not exist). */
export type AuxAccountViewV22 = Pick<AccountInfo<Uint8Array>, "owner" | "lamports"> | null;

/**
 * Pick the aux tail for one CloseSlab from the marker and the live CreatorFeePayee accounts.
 *   - InsuranceUnits / registry: included whenever the marker bit is set (the address is required even if the account
 *     is gone or foreign-owned: the program then counts it as closed).
 *   - CreatorFeePayee: included only when it exists, is owned by `programId` and has lamports.
 *
 * @param a.programId   Wrapper program id.
 * @param a.market      Market account.
 * @param a.marketData  Raw market account bytes.
 * @param a.creatorFeePayees  Live accounts at `deriveCreatorFeePayeeV22(programId, market, i)` for i = 0..slots (same
 *   order as {@link closeSlabAuxAccountsV22}`.slice(2)`); may be shorter (missing entries count as absent).
 * @returns The tail, the marker and how many recorded payees were not found.
 * @example
 * ```ts
 * const tail = selectCloseSlabAuxTailV22({ programId, market, marketData, creatorFeePayees: infos });
 * ```
 */
export function selectCloseSlabAuxTailV22(a: {
  programId: PublicKey;
  market: PublicKey;
  marketData: Uint8Array;
  creatorFeePayees: readonly AuxAccountViewV22[];
}): CloseSlabAuxTailV22 {
  const marker = readAuxRentMarkerV22(a.marketData);
  const metas: AccountMeta[] = [];
  const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
  if (marker.insUnitsOpen) metas.push(w(deriveInsuranceUnitsV22(a.programId, a.market)[0]));
  if (marker.lpVaultRegistryOpen) metas.push(w(deriveLpVaultRegistry(a.programId, a.market)[0]));
  let found = 0;
  if (marker.creatorFeePayeeOpen > 0) {
    const g = resolveMarketGeometry(a.marketData, { parser: "selectCloseSlabAuxTailV22", strictLength: false });
    const n = Math.min(g.slotCount, a.creatorFeePayees.length, 0xffff);
    for (let i = 0; i < n; i++) {
      const info = a.creatorFeePayees[i];
      if (!info || info.lamports <= 0 || !info.owner.equals(a.programId)) continue;
      metas.push(w(deriveCreatorFeePayeeV22(a.programId, a.market, i)[0]));
      found++;
    }
  }
  return { metas, marker, missingCreatorFeePayees: Math.max(0, marker.creatorFeePayeeOpen - found) };
}

/**
 * Fetch and pick the CloseSlab aux tail: reads the market (unless `marketData` is given), and only when the marker
 * records CreatorFeePayee PDAs, fetches them in one `getMultipleAccountsInfo` per 100 addresses.
 *
 * @param connection  RPC connection.
 * @param programId   Wrapper program id.
 * @param market      Market account.
 * @param opts.marketData  Pre-fetched market bytes (must be current).
 * @param opts.commitment  RPC commitment.
 * @returns See {@link selectCloseSlabAuxTailV22}.
 * @throws If the market account does not exist.
 * @example
 * ```ts
 * const { metas } = await fetchCloseSlabAuxTailV22(connection, programId, market);
 * const ixs = planCloseSlabAttempt({ ...args, auxAccounts: metas });
 * ```
 */
export async function fetchCloseSlabAuxTailV22(
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">,
  programId: PublicKey,
  market: PublicKey,
  opts: { marketData?: Uint8Array; commitment?: Commitment } = {},
): Promise<CloseSlabAuxTailV22> {
  let marketData = opts.marketData;
  if (!marketData) {
    const info = await connection.getAccountInfo(market, opts.commitment);
    if (!info) throw new Error(`fetchCloseSlabAuxTailV22: market ${market.toBase58()} not found`);
    marketData = new Uint8Array(info.data);
  }
  const marker = readAuxRentMarkerV22(marketData);
  let creatorFeePayees: AuxAccountViewV22[] = [];
  if (marker.creatorFeePayeeOpen > 0) {
    const keys = closeSlabAuxAccountsV22(programId, market, marketData).slice(2);
    for (let i = 0; i < keys.length; i += 100) {
      const got = await connection.getMultipleAccountsInfo(keys.slice(i, i + 100), opts.commitment);
      creatorFeePayees = creatorFeePayees.concat(got.map((x) => (x ? { owner: x.owner, lamports: x.lamports } : null)));
    }
  }
  return selectCloseSlabAuxTailV22({ programId, market, marketData, creatorFeePayees });
}

