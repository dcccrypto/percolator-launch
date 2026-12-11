/**
 * The Devnet v2.2 wrapper error codes 104..=119, 123..=135 (percolator-prog release/v22-wrapper, waves A to D),
 * kept OUT of `WRAPPER_ERR` and `WRAPPER_ERR_V21` for the same reason: those are pinned to the deployed wrapper.
 * Names are the Rust variant names (as in the SDK table `PERCOLATOR_ERRORS_V22`); codes 120..=122 stay in
 * `WRAPPER_ERR_V21`. Only interpreted when `NEXT_PUBLIC_V22` is on.
 */
export const WRAPPER_ERR_V22 = {
  PriceBandPinned: 104,
  PriceBandConfigInvalid: 105,
  HoldingRentConfigInvalid: 106,
  BondTrancheImpaired: 107,
  BondCapacityLocked: 108,
  BondWithdrawCooldown: 109,
  BondConfigInvalid: 110,
  PriceBandPositionCap: 111,
  PriceBandTooNarrow: 112,
  PriceBandLegBelowMinNotional: 113,
  RescueRefused: 114,
  RescueNavFloor: 115,
  InsuranceBackstopRefused: 116,
  RedemptionBelowMinPayout: 117,
  ExitRequiresLossCurrent: 118,
  LotConfigInvalid: 119,
  BondDepositAboveCap: 123,
  BondSlippage: 124,
  G9AllowlistTimelock: 125,
  PositionCapReached: 126,
  CounterpartyPositionCapReached: 127,
  DepthInputInvalid: 128,
  DepthSourceInvalid: 129,
  GrowthTierConfigInvalid: 130,
  // v2.2 leverage guard (percolator-prog fix/v22-lev-audit-2026-10-28, wire spec v22-lev-guard-wire-spec-2026-10-28)
  CreatorStakeBelowMinimum: 131,
  LevGuardRequired: 132,
  LevGuardRefused: 133,
  LevGuardInvalid: 134,
  LpStopNotTriggered: 135,
  // prog #816 (6814fad9): CloseSlab while an aux PDA recorded in asset 0's marker was not passed.
  CloseSlabAuxRentOpen: 137,
  // v22dev items 3 / 5 (out/dev-gate-abi.md, DRAFT until the gate council): 140 on every build, 141-146 on a beta-gate build.
  OracleStaleOpen: 140,
  // In-transaction OPEN gate (jobs-1209/jobgate/DESIGN.md): 162 spot proof missing/invalid, no live pool depth reading, or open fee below the 30 bps band (prog #840 r3) on a pinned market, 163 pool spot > 30 bps from the mark.
  SpotProofMissing: 162,
  SpotProofDeviation: 163,
  BetaNotAllowlisted: 141,
  BetaWalletDepositCap: 142,
  BetaMarketTvlCap: 143, // percolator-prog #832: a per-market vault cap (was a global counter)
  BetaReduceOnly: 144,
  BetaGateInvalid: 145,
  BetaAdminOnly: 146, // RETIRED at percolator-prog #832: never emitted
  // percolator-prog #832 (docs/beta-gate-abi.md §1)
  BetaLaunchRule: 147,
  BetaMarketLimit: 148,
  BetaOiCap: 149,
  BetaFeeRaise: 150,
  BetaMarketNotTerminal: 151,
  BetaBondUnsettled: 152,
  BetaNotEvictable: 153,
} as const;

export type WrapperErrorV22Name = keyof typeof WRAPPER_ERR_V22;

export const V22_NAME_BY_CODE: Readonly<Record<number, string>> = Object.freeze(
  Object.fromEntries(Object.entries(WRAPPER_ERR_V22).map(([k, v]) => [v, k])),
);

/** Stake program v5 error codes 33..=48 (percolator-stake src/error.rs, fix/v22-stake-310-313-combined), stable Rust names. */
export const STAKE_ERR_V5 = {
  ConsentRequired: 33,
  DeprecatedV5: 34,
  InsuranceUnitsInvalid: 35,
  LiquidityBufferExhausted: 36,
  SyncCooldownActive: 37,
  InvalidDeployConfig: 38,
  NotProtocolAuthority: 39,
  NoPendingDeployTarget: 40,
  NotSupportedOnFirstLoss: 41,
  AssetAdminNotBurned: 42,
  NothingToSync: 43,
  InsuranceReadingsDiverged: 44,
  InsuranceUnitsMismatch: 45,
  CreatorAccountRequired: 46,
  InsuranceCustodyNotBound: 47,
  MultiAssetMarketNotSupported: 48,
} as const;

/**
 * Stake error 28 (`DepositBelowMinimumLiquidity`): a first deposit of 1,000 atoms or less into an EMPTY pool, senior tranche or
 * junior tranche. Since percolator-stake R-1 each sub-pool locks its own 1,000 dead shares, so this is no longer only the pool's
 * first-ever deposit. Kept apart from {@link STAKE_ERR_V5} (the v5-only 33..=48 block).
 */
export const STAKE_ERR_DEPOSIT_BELOW_MIN_LIQUIDITY = 28;

/** Codes the app treats as "the exit/trade can be retried automatically in the same action". */
export const V22_AUTO_RETRY_CODES: readonly number[] = [WRAPPER_ERR_V22.ExitRequiresLossCurrent];
/** Codes that mean "re-quote and show the new minimum". */
export const V22_REQUOTE_CODES: readonly number[] = [WRAPPER_ERR_V22.RedemptionBelowMinPayout, WRAPPER_ERR_V22.BondSlippage];
/** Codes that are the band lag: not an error, closing reopens by itself. */
export const V22_BAND_LAG_CODE = WRAPPER_ERR_V22.PriceBandPinned;

/** v2.2 codes that behave like engine locks (wait and retry): 104 band catching up, 118 exit refreshing. */
export const V22_ENGINE_LOCK_CODES: readonly number[] = [WRAPPER_ERR_V22.PriceBandPinned, WRAPPER_ERR_V22.ExitRequiresLossCurrent];
