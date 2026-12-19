/**
 * RustLegacyAdapter: the rollback engine. It deliberately implements NOTHING: with `NEXT_PUBLIC_PERCOLATOR_ENGINE`
 * unset (or `rust`) every page and hook runs the existing slab-based v2.2 code (SlabProvider, useTrade, useDeposit,
 * ...) exactly as before this change. The adapter exists so the switch is one explicit value and so a flow written
 * against `EngineAdapter` fails loudly (EngineUnsupportedError) instead of silently doing nothing if it is ever
 * mounted on the rust engine.
 *
 * Moving the rust flows behind the interface is NOT part of the migration: the Rust engine is frozen and is only
 * the fallback until the Lean replacement is demonstrated (README pin policy, O-LEAN-MIGRATE).
 */
import type { PublicKey } from "@solana/web3.js";
import { EngineUnsupportedError, type EngineAdapter, type EngineCapabilities, type EngineInfo } from "./types";

export const RUST_CAPABILITIES: EngineCapabilities = {
  listMarkets: false, account: false, depositWithdraw: false, trade: false, lpVault: false, createMarket: false, legacyHooks: true,
};

const no = (flow: string) => (): never => { throw new EngineUnsupportedError("rust", flow, "the rust engine runs through the legacy slab hooks"); };

export class RustLegacyAdapter implements EngineAdapter {
  readonly kind = "rust" as const;
  readonly capabilities = RUST_CAPABILITIES;
  info = (): Promise<EngineInfo> => { throw new EngineUnsupportedError("rust", "info"); };
  getMarkets = no("getMarkets") as EngineAdapter["getMarkets"];
  findAccount = no("findAccount") as EngineAdapter["findAccount"];
  getAccount = no("getAccount") as EngineAdapter["getAccount"];
  quoteTokenAccount = no("quoteTokenAccount") as (owner: PublicKey) => Promise<PublicKey>;
  planCreateAccount = no("planCreateAccount") as EngineAdapter["planCreateAccount"];
  planDeposit = no("planDeposit") as EngineAdapter["planDeposit"];
  planWithdraw = no("planWithdraw") as EngineAdapter["planWithdraw"];
  planOpen = no("planOpen") as EngineAdapter["planOpen"];
  planClose = no("planClose") as EngineAdapter["planClose"];
  planRealizeFlat = no("planRealizeFlat") as EngineAdapter["planRealizeFlat"];
  planCloseAccount = no("planCloseAccount") as EngineAdapter["planCloseAccount"];
  getVault = no("getVault") as EngineAdapter["getVault"];
  planVaultDeposit = no("planVaultDeposit") as EngineAdapter["planVaultDeposit"];
  planVaultRequestWithdraw = no("planVaultRequestWithdraw") as EngineAdapter["planVaultRequestWithdraw"];
  planVaultWithdraw = no("planVaultWithdraw") as EngineAdapter["planVaultWithdraw"];
  planVaultCancelWithdraw = no("planVaultCancelWithdraw") as EngineAdapter["planVaultCancelWithdraw"];
  isTransientError(): boolean { return false; }
  describeError(code: number): string { return `custom:${code}`; }
  explainError(e: unknown): string { return e instanceof Error ? e.message : String(e); }
}
