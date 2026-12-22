/**
 * Engine adapter boundary (O-LEAN-MIGRATE L3-app).
 *
 * The app talks to ONE of two on-chain engines:
 *   - "rust": our frozen v2.2 wrapper + engine (slab per market, SlabProvider, the hooks under app/hooks). That path
 *     is unchanged and is the rollback: `NEXT_PUBLIC_PERCOLATOR_ENGINE` unset or `rust` means no Lean code runs.
 *   - "lean": Toly's Lean Core + companions (Dex + Market accounts, Portfolio accounts, PercolatorVault), driven
 *     through @percolator/lean (vendored percolator-cli encoders; this app writes NO encoder of its own).
 *
 * Flows (lib/engine/flows.ts, hooks/lean/*) are written against `EngineAdapter` only. Nothing in this file imports
 * an engine package, so it is safe to import anywhere (including the rust path).
 *
 * Units: `bigint` = on-chain integers. USD-like quote amounts are quote-mint atoms (USDC: 6 decimals); sizes are
 * POS_SCALE (1e6) units of the base asset; prices are quote atoms per whole base unit (e6 for a 6-decimal quote).
 */
import type { AccountFigure, LegHealth } from "./leg-health-types";
// type-only (erased at build): the raw state shape the Lean health function reads; no engine package is loaded by it
import type { HealthInput } from "./leg-health";
import type { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

export type EngineKind = "rust" | "lean";
export type Side = "long" | "short";

/** What the active adapter can do today. A `false` flow is hidden/disabled in the UI, never faked. */
export interface EngineCapabilities {
  listMarkets: boolean;
  account: boolean; // create / read the trading account (Lean: Portfolio)
  depositWithdraw: boolean;
  trade: boolean; // open / close a position
  lpVault: boolean; // PercolatorVault deposit / withdraw
  createMarket: boolean; // waits on the launcher companion on Lean
  /** the rust adapter sets this: flows run through the legacy slab hooks, not through this interface */
  legacyHooks: boolean;
}

export interface EngineMarket {
  id: string; // Lean: symbol (BTC, ETH), unique within the Dex; Rust: slab address
  symbol: string;
  address: PublicKey; // Lean: Market account; Rust: slab
  status: "active" | "winddown" | "resolved" | "tombstoned" | "unknown";
  /** quote atoms per whole base unit */
  markPrice: bigint;
  /** staleness of the on-chain mark (slots since last oracle update), if the adapter knows the slot */
  oracleAgeSlots: bigint | null;
  maxStalenessSlots: bigint;
  imBps: bigint;
  mmBps: bigint;
  tradeFeeBps: bigint;
  oiLong: bigint; // POS_SCALE units
  oiShort: bigint;
}

export interface EnginePosition {
  marketId: string;
  symbol: string;
  side: Side;
  /** effective size in POS_SCALE units (after ADL scaling) */
  size: bigint;
  /** raw basis of the leg (before ADL scaling). NOT the quantity to send when closing: see closeSize */
  rawSize: bigint;
  /**
   * The largest quantity one close trade can take off this leg (Core legCloseCapU64: floor(raw * oi / rawSide), = rawSize on an unreduced
   * side). Sending more opens the surplus as a fresh opposite position. Absent on engines that do not scale by ADL (then `size`).
   */
  closeSize?: bigint;
  /** size * mark, quote atoms */
  notional: bigint;
  /** unsettled PnL at the market's current cumulative K (signed, quote atoms) */
  unsettledPnl: bigint;
  /** PnL already booked on the leg but not yet moved into free capital (quote atoms) */
  bookedPnl: bigint;
  /** unsettledPnl + bookedPnl */
  pnl: bigint;
  /** maintenance margin cached by the program at the leg's last refresh */
  maintenanceMargin: bigint;
  /** a market outside the deployment's list (made through the launcher): shown and counted, but closed from its market card, not by symbol */
  foreign?: boolean;
  /** this position's OWN health by the program's per-position rule, with its liquidation price (Lean only; see lib/engine/leg-health.ts) */
  health?: LegHealth;
  /** the market account address (Lean), so a row can be matched to its market without the label */
  marketAddress?: string;
}

export interface EngineAccount {
  address: PublicKey;
  owner: PublicKey;
  /** free collateral, quote atoms */
  capital: bigint;
  /** collateral locked against losing legs */
  lockedMargin: bigint;
  /** capital + locked + pnl (derived, quote atoms) */
  equity: bigint;
  totalMaintenanceMargin: bigint;
  totalInitialMargin: bigint;
  positions: EnginePosition[];
  /** the account figure and the positions that are at risk while it looks fine (Lean only). `equity` above is the account-wide figure. */
  health?: { account: AccountFigure; hidden: LegHealth[] };
  /** raw state the health was computed from, kept so the order preview can project an order onto it (Lean only) */
  healthState?: HealthInput;
}

export interface EngineVault {
  address: PublicKey;
  /** total vault NAV, quote atoms */
  nav: bigint;
  totalShares: bigint;
  /** NAV per share, scaled 1e6 (0 when there are no shares) */
  sharePriceE6: bigint;
  /** withdraw delay the vault enforces, slots (0 if none) */
  withdrawDelaySlots: bigint;
  /** the wallet's receipt, if any */
  receipt: null | {
    address: PublicKey;
    shares: bigint;
    pendingWithdrawShares: bigint;
    withdrawUnlockSlot: bigint;
    /** shares * share price, quote atoms */
    value: bigint;
  };
}

/** An unsigned transaction body. `signers` are fresh keypairs created for this plan (their keys sign too). */
export interface EnginePlan {
  label: string;
  instructions: TransactionInstruction[];
  signers: Keypair[];
  /** address of the account the plan creates, if any */
  created?: PublicKey;
  /** the worst price (quote atoms per whole base unit) a trade plan accepts; absent for plans that are not a priced trade */
  limitPrice?: bigint;
}

export interface EngineInfo {
  kind: EngineKind;
  quoteMint: PublicKey;
  quoteDecimals: number;
  cluster: string | null;
  programs: Record<string, PublicKey>;
}

export class EngineUnsupportedError extends Error {
  constructor(readonly engine: EngineKind, readonly flow: string, detail?: string) {
    super(`${flow} is not available on the ${engine} engine adapter${detail ? `: ${detail}` : ""}`);
    this.name = "EngineUnsupportedError";
  }
}

export interface OpenArgs {
  owner: PublicKey;
  account: PublicKey;
  marketId: string;
  side: Side;
  /** POS_SCALE units to add in THIS fill (the flow loops until the wanted size is reached) */
  size: bigint;
  maxSlippageBps?: bigint;
  /** worst price this fill accepts; absent = the adapter's mark +/- maxSlippageBps. openFlow pins it to the FIRST fill's limit (audit M-3) */
  limitPrice?: bigint;
}
export interface CloseArgs {
  owner: PublicKey;
  account: PublicKey;
  marketId: string;
  /** POS_SCALE units to close in this fill, in EFFECTIVE units (<= the position's closeSize); default = the whole leg */
  size?: bigint;
  maxSlippageBps?: bigint;
}

export interface EngineAdapter {
  readonly kind: EngineKind;
  readonly capabilities: EngineCapabilities;
  info(): Promise<EngineInfo>;

  // ---- reads
  getMarkets(): Promise<EngineMarket[]>;
  /** the owner's trading account (Lean: the first Portfolio of the Dex owned by `owner`), or null */
  findAccount(owner: PublicKey): Promise<EngineAccount | null>;
  getAccount(address: PublicKey): Promise<EngineAccount | null>;
  /**
   * Tell the adapter which account the owner now has (called after a create lands). Owner scans (getProgramAccounts) are
   * cached / lagging on public RPC and can miss a brand-new account for minutes; a remembered address is read directly.
   */
  rememberAccount?(owner: PublicKey, address: PublicKey): void;
  /** the owner's token account for the quote mint */
  quoteTokenAccount(owner: PublicKey): Promise<PublicKey>;

  // ---- plans (unsigned; signing + sending is the caller's, see lib/engine/send.ts)
  planCreateAccount(a: { owner: PublicKey }): Promise<EnginePlan>;
  planDeposit(a: { owner: PublicKey; account: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<EnginePlan>;
  /** amount omitted = everything withdrawable */
  planWithdraw(a: { owner: PublicKey; account: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<EnginePlan>;
  /** ONE fill; the matcher may clamp it, so the flow reads the account back and repeats */
  planOpen(a: OpenArgs): Promise<EnginePlan>;
  planClose(a: CloseArgs): Promise<EnginePlan>;
  /** bookings of flat legs so the capital is withdrawable; [] when nothing to do */
  planRealizeFlat(a: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan | null>;
  planCloseAccount(a: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan>;

  // ---- LP vault
  getVault(owner?: PublicKey): Promise<EngineVault | null>;
  planVaultDeposit(a: { owner: PublicKey; sourceToken: PublicKey; amount: bigint; minSharesOut?: bigint }): Promise<EnginePlan>;
  planVaultRequestWithdraw(a: { owner: PublicKey; shares?: bigint }): Promise<EnginePlan>;
  planVaultWithdraw(a: { owner: PublicKey; destToken: PublicKey; shares?: bigint }): Promise<EnginePlan>;
  planVaultCancelWithdraw(a: { owner: PublicKey }): Promise<EnginePlan>;

  /** transient refusals worth re-planning and re-sending (oracle same-slot / stale / stale leg) */
  isTransientError(code: number | null): boolean;
  describeError(code: number): string;
  /** one readable line for a failed send: WHICH program refused and WHY (decodes by the program that raised it, not by the bare number) */
  explainError(e: unknown): string;
}
