/**
 * v22dev item 14: the beta gate's on-chain state, read-only (out/dev-gate-abi.md §2, DRAFT until the gate council).
 *
 * Build flag `NEXT_PUBLIC_BETA_GATE=1` (literal read, inlined by Next): only a deployment pointed at a `beta-gate`
 * wrapper build sets it. Off = nothing here runs (no reads, no banner, no hidden routes).
 *
 * Accounts (owner = wrapper; 16-byte header `MAGIC u64 | VERSION u16 | kind u8 | 5 x 0`; little-endian):
 *   gate   PDA ["beta_gate"]          kind 20, 208 B: flags (bit0 REDUCE_ONLY), roles, global cap / deposited, wallet cap
 *   entry  PDA ["beta_allow", wallet] kind 21, 120 B: allowed, wallet, cap_atoms (0 = gate default), deposited_atoms
 * Decoders refuse anything with the wrong length, magic or kind (null), never guess.
 */
import { PublicKey } from "@solana/web3.js";
import { WRAPPER_MAGIC } from "@/lib/limits/constants";

export { isBetaGateEnabled, isBetaGateBlockedPath, BETA_GATE_BLOCKED_PATHS } from "./beta-gate-flag";

export const BETA_GATE_SEED = "beta_gate";
export const BETA_ALLOW_SEED = "beta_allow";
export const BETA_GATE_KIND = 20;
export const BETA_ALLOW_KIND = 21;
export const BETA_GATE_LEN = 208;
export const BETA_ALLOW_LEN = 120;
export const BETA_FLAG_REDUCE_ONLY = 1;
const H = 16;


export function betaGatePda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from(BETA_GATE_SEED)], programId)[0];
}

export function betaAllowPda(programId: PublicKey, wallet: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from(BETA_ALLOW_SEED), wallet.toBuffer()], programId)[0];
}

export interface BetaGateState {
  version: number;
  flags: number;
  reduceOnly: boolean;
  admin: PublicKey;
  allowlistAuthority: PublicKey;
  guardian: PublicKey;
  globalDepositCapAtoms: bigint;
  globalDepositedAtoms: bigint;
  defaultWalletCapAtoms: bigint;
  maxOpenOracleAgeSlots: bigint;
}

export interface BetaAllowEntry {
  version: number;
  allowed: boolean;
  wallet: PublicKey;
  capAtoms: bigint;
  depositedAtoms: bigint;
}

function u128(dv: DataView, off: number): bigint {
  return dv.getBigUint64(off, true) | (dv.getBigUint64(off + 8, true) << 64n);
}

function header(data: Uint8Array, len: number, kind: number): DataView | null {
  if (data.length !== len) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (dv.getBigUint64(0, true) !== WRAPPER_MAGIC) return null;
  if (data[10] !== kind) return null;
  return dv;
}

export function decodeBetaGate(data: Uint8Array): BetaGateState | null {
  const dv = header(data, BETA_GATE_LEN, BETA_GATE_KIND);
  if (!dv) return null;
  const b = H;
  const flags = data[b + 1];
  return {
    version: data[b],
    flags,
    reduceOnly: (flags & BETA_FLAG_REDUCE_ONLY) !== 0,
    admin: new PublicKey(data.slice(b + 8, b + 40)),
    allowlistAuthority: new PublicKey(data.slice(b + 40, b + 72)),
    guardian: new PublicKey(data.slice(b + 72, b + 104)),
    globalDepositCapAtoms: u128(dv, b + 104),
    globalDepositedAtoms: u128(dv, b + 120),
    defaultWalletCapAtoms: u128(dv, b + 136),
    maxOpenOracleAgeSlots: dv.getBigUint64(b + 152, true),
  };
}

export function decodeBetaAllow(data: Uint8Array): BetaAllowEntry | null {
  const dv = header(data, BETA_ALLOW_LEN, BETA_ALLOW_KIND);
  if (!dv) return null;
  const b = H;
  return {
    version: data[b],
    allowed: data[b + 1] === 1,
    wallet: new PublicKey(data.slice(b + 8, b + 40)),
    capAtoms: u128(dv, b + 40),
    depositedAtoms: u128(dv, b + 56),
  };
}

const sat = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);

export interface BetaRoom {
  /** The wallet is on the list (entry exists and allowed). */
  listed: boolean;
  /** Atoms this wallet may still deposit (wallet cap and global cap both apply). 0 when not listed. */
  walletRoomAtoms: bigint;
  /** Atoms left under the global cap. */
  globalRoomAtoms: bigint;
}

/** §2.2: cap = entry.cap_atoms || gate.default_wallet_cap_atoms; room = min(cap - deposited, global cap - global deposited). */
export function betaRoom(gate: BetaGateState, entry: BetaAllowEntry | null): BetaRoom {
  const globalRoomAtoms = sat(gate.globalDepositCapAtoms, gate.globalDepositedAtoms);
  if (!entry || !entry.allowed) return { listed: false, walletRoomAtoms: 0n, globalRoomAtoms };
  const cap = entry.capAtoms !== 0n ? entry.capAtoms : gate.defaultWalletCapAtoms;
  const own = sat(cap, entry.depositedAtoms);
  return { listed: true, walletRoomAtoms: own < globalRoomAtoms ? own : globalRoomAtoms, globalRoomAtoms };
}
