// Split from v22-stake.ts (vendored, see ./index.ts): the table is verbatim. No runtime imports.
import type { ErrorInfo } from "@percolatorct/sdk";

/**
 * StakeError codes 33 to 48 (v5), with the stable Rust variant name and a calm one-line user message.
 * Codes 0 to 32 are the v2.1 table (`STAKE_ERRORS`); {@link decodeStakeErrorV5} covers all of them. Note
 * `STAKE_ERRORS[32]` still says "VERSION 18": on a v2.2 stake it pins VERSION 19 (see the PR notes).
 */
export const STAKE_ERRORS_V5: Readonly<Record<number, ErrorInfo>> = Object.freeze({
  // Not a v5 code: the stake-side refusal the v2.2 deposit UI can reach. A first deposit of 1,000 atoms or less into an EMPTY
  // pool / senior / junior sub-pool cannot lock its dead-share floor (percolator-stake R-1, aebbff6). Nothing is locked.
  28: { name: "DepositBelowMinimumLiquidity", hint: "First deposit into this pool must be more than 1,000 units." },
  // Not a v5 code either (percolator-stake F3 dead-share guard): AccrueFees refused while only the dead-share floor is staked.
  29: { name: "NoRealLpHolders", hint: "There are no stakers in this pool yet, so there are no fees to book. Nothing changed; this works after the first real deposit." },
  33: { name: "ConsentRequired", hint: "Please review and accept the current risk text, then try again." },
  34: { name: "DeprecatedV5", hint: "This action was removed in stake v5; deployment now happens through the automatic sync." },
  35: { name: "InsuranceUnitsInvalid", hint: "The market's insurance record is not available right now; try again in a moment." },
  36: { name: "LiquidityBufferExhausted", hint: "This withdrawal is larger than the liquid part of the pool; the rest returns after the next sync." },
  37: { name: "SyncCooldownActive", hint: "The pool was synced a moment ago; try again shortly." },
  38: { name: "InvalidDeployConfig", hint: "These deployment settings are not allowed for this pool." },
  39: { name: "NotProtocolAuthority", hint: "Raising the deployment target needs the protocol authority." },
  40: { name: "NoPendingDeployTarget", hint: "There is no pending target to apply yet, or its waiting period has not ended." },
  41: { name: "NotSupportedOnFirstLoss", hint: "This feature is not available on a first-loss pool." },
  42: { name: "AssetAdminNotBurned", hint: "The market admin must be burned before this pool can deploy into insurance." },
  43: { name: "NothingToSync", hint: "Nothing to sync: the pool is already close to its target." },
  44: { name: "InsuranceReadingsDiverged", hint: "The market's insurance is lent out right now; deposits and syncs wait until it is repaid." },
  45: { name: "InsuranceUnitsMismatch", hint: "The market's insurance record did not update as expected; nothing was changed." },
  // percolator-stake fix/v22-stake-310-313-combined (security review 2026-10-14):
  // 46: RecoverTerminalInsurance's close-out owes the creator (pool.admin) part of the vault surplus and no creator token account was passed.
  46: { name: "CreatorAccountRequired", hint: "This pool's creator is owed part of what's left, so their account must be included to finish the close-out. Nothing was changed." },
  // 47: BurnAssetAdmin before asset 0's insurance authority AND operator are both the pool's vault_auth.
  47: { name: "InsuranceCustodyNotBound", hint: "Hand this market's insurance to the stake pool first; the admin key can be burned after that. Nothing was changed." },
  // 48: InitPool / BindInsuranceAuthority on a multi-asset market, or (InitPool) one whose permissionless market-init fee is not 0.
  48: { name: "MultiAssetMarketNotSupported", hint: "Stake pools need a single-asset market (and, for a new pool, the fee for adding assets set to 0). Nothing was changed." },
}) as Readonly<Record<number, ErrorInfo>>;
