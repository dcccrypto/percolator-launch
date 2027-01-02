/**
 * P3 Earn transaction plan (tags 75 / 76 / 77 on a vault-owned-LP market), from the handler
 * bodies at feat/p3-vault-owned-lp@424fe7e4:
 *
 *   - a BOUND registry (`_reserved[0] == 1`) makes the vault-LP tail REQUIRED, fail closed:
 *     75 [11] vault_lp_state (w) + [12] lp, 77 [13] + [14]; 76 takes quote accounts [8..10] read-only (D1);
 *   - 77 (bound) refuses VaultLpHarvestPending (84) while LP fees are harvestable (P3-K1): bundle
 *     78 in front, in the same tx. Since 07a1d0eb 78 also runs on a Resolved bound vault once
 *     terminal-flat (the only state a Resolved 77 is allowed in), so the same bundle works there;
 *   - 75 (bound) refuses 84 whenever fees are harvestable (P3-L1, percolator-prog#859 C-7): bundle 78
 *     first (on a bound vault with no real seniors it credits the junior);
 *   - #859 round 2: the 78 in front is the BUNDLED form (trailer 1, a no-op success when nothing is
 *     pending), and a Live bound 75 / 77 always carries it: a crank by anyone else first, or a fee
 *     accruing between our read and landing, can then never fail the user's tx (38 / 84);
 *   - registry flag other than 0/1 => the program refuses every Earn op (InvalidAccountData).
 * Pure; the hook reads the accounts and executes.
 */
import { invalidateUpgradeDetection } from "@/lib/program-upgrade-detect";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { ACCOUNTS_LP_VAULT_DEPOSIT, buildAccountMetas, buildIx, deriveLpBackingLedger, encodeDepositToLpVault, encodeExecuteRedemption, WELL_KNOWN } from "@percolatorct/sdk";
import { encodeRequestRedeemLpSharesV22 } from "@/lib/v22/sdk/v22-wire";
import { buildLpVaultCrankFeesIx, withBoundVaultLpTail } from "./p3-ix";
import type { EarnMarketLayout } from "./earn-market-layout";
import { MARKET_MODE_LIVE, TAG_DEPOSIT_TO_LP_VAULT, TAG_EXECUTE_REDEMPTION, TAG_REQUEST_REDEEM_LP_SHARES } from "./constants";
import { isRefusedAfterSigning } from "@/lib/error-text";

export type EarnOp = typeof TAG_DEPOSIT_TO_LP_VAULT | typeof TAG_REQUEST_REDEEM_LP_SHARES | typeof TAG_EXECUTE_REDEMPTION;

export interface EarnP3Context {
  /** decodeLpVaultRegistryBound: false (legacy vault), true (P3 bound), "invalid", null (unreadable). */
  bound: boolean | "invalid" | null;
  vaultLpState: PublicKey;
  /** VaultLpStateV18.lp_portfolio (null = the state account could not be decoded). */
  lpPortfolio: PublicKey | null;
  /** lp_vault_harvestable_fee_atoms (null = unreadable). */
  harvestable: bigint | null;
  registryShares: bigint | null;
  mode: number;
  /** F-14: Resolved + no materialized portfolio + c_tot 0. */
  terminalFlat?: boolean;
  /** F-14 claim-free residual (decodeTerminalBacking); null = unreadable. */
  terminalResidual?: bigint | null;
  /**
   * Devnet v2.1: the P2b `VaultLpExtV19` PDA, present ONLY when it exists on chain (flag-gated read in
   * earn-p3-read.ts). Once it exists a bound 78 needs it at [7] (+ the LP at [8]). Absent => today's lists.
   */
  vaultLpExt?: PublicKey | null;
  /**
   * The market account's layout (earn-market-layout.ts). "retired" (variant B / C under a variant-D wrapper) =>
   * every Earn op is refused before anything is sent. Absent / null => unknown, unchanged behaviour.
   */
  marketLayout?: EarnMarketLayout | null;
}

export type EarnTxPlan =
  | { ok: true; tail: { vaultLpState: PublicKey; lpPortfolio: PublicKey; vaultLpExt?: PublicKey } | null; prependHarvest: boolean }
  | { ok: false; reason: "registry-invalid" | "vault-lp-unreadable" | "market-layout-retired" };

export function earnTxPlan(op: EarnOp, c: EarnP3Context): EarnTxPlan {
  // The wrapper refuses the market account itself (InvalidAccountData): nothing on it can land.
  if (c.marketLayout === "retired") return { ok: false, reason: "market-layout-retired" };
  if (op === TAG_REQUEST_REDEEM_LP_SHARES) return { ok: true, tail: null, prependHarvest: false };
  if (c.bound === "invalid") return { ok: false, reason: "registry-invalid" };
  // Unreadable registry: send the legacy shape; a bound vault then fails closed on-chain
  // (NotEnoughAccountKeys) rather than being priced off backing alone.
  if (c.bound !== true) return { ok: true, tail: null, prependHarvest: false };
  if (!c.lpPortfolio) return { ok: false, reason: "vault-lp-unreadable" };
  const tail = { vaultLpState: c.vaultLpState, lpPortfolio: c.lpPortfolio, ...(c.vaultLpExt ? { vaultLpExt: c.vaultLpExt } : {}) };
  const pending = c.harvestable !== null && c.harvestable > 0n;
  const live = c.mode === MARKET_MODE_LIVE;
  if (op === TAG_EXECUTE_REDEMPTION) {
    // F-14: at terminal-flat a residual also makes 77 refuse 84 until 78 absorbed it.
    const residual = !live && c.terminalFlat === true && (c.terminalResidual ?? 0n) > 0n;
    return { ok: true, tail, prependHarvest: live || pending || residual };
  }
  // 75 (bound): Live only; the program refuses a deposit in any other mode
  return { ok: true, tail, prependHarvest: live };
}

// ── Assembly (shared by useInsuranceLP and the LiteSVM bridge, so the sim runs THIS code) ──

type OkPlan = Extract<EarnTxPlan, { ok: true }>;

function harvestIx(p: { programId: PublicKey; cranker: PublicKey; market: PublicKey; registry: PublicKey; ledger: PublicKey; siblingLedger: PublicKey; domain: number }, plan: OkPlan): TransactionInstruction[] {
  if (!plan.prependHarvest || !plan.tail) return [];
  const { vaultLpState, vaultLpExt, lpPortfolio } = plan.tail;
  return [buildLpVaultCrankFeesIx({ ...p, bundled: true, bound: { vaultLpState, ...(vaultLpExt ? { ext: vaultLpExt, lpPortfolio } : {}) } })];
}

/**
 * [78 if the plan says so, 75]. 75 accounts (`handle_deposit_to_lp_vault`): [depositor (s,w),
 * market (w), registry (w), lpMint (w), depositorLpAta (w), sourceToken (w), vaultToken (w),
 * ledger (w), tokenProgram, systemProgram, siblingLedger (w)] (+ bound tail [11], [12]).
 */
export function buildEarnDepositIxs(p: {
  programId: PublicKey;
  depositor: PublicKey;
  market: PublicKey;
  registry: PublicKey;
  lpMint: PublicKey;
  depositorLpAta: PublicKey;
  sourceToken: PublicKey;
  vaultToken: PublicKey;
  ledger: PublicKey;
  siblingLedger: PublicKey;
  domain: number;
  amount: bigint;
  plan: OkPlan;
}): TransactionInstruction[] {
  const base = buildAccountMetas(ACCOUNTS_LP_VAULT_DEPOSIT, [
    p.depositor,
    p.market,
    p.registry,
    p.lpMint,
    p.depositorLpAta,
    p.sourceToken,
    p.vaultToken,
    p.ledger,
    WELL_KNOWN.tokenProgram,
    WELL_KNOWN.systemProgram,
    p.siblingLedger,
  ]);
  const keys = p.plan.tail ? withBoundVaultLpTail(TAG_DEPOSIT_TO_LP_VAULT, base, p.plan.tail.vaultLpState, p.plan.tail.lpPortfolio) : base;
  return [
    ...harvestIx({ programId: p.programId, cranker: p.depositor, market: p.market, registry: p.registry, ledger: p.ledger, siblingLedger: p.siblingLedger, domain: p.domain }, p.plan),
    buildIx({ programId: p.programId, keys, data: encodeDepositToLpVault({ amount: p.amount.toString(), domain: p.domain }) }),
  ];
}

/**
 * [78 if the plan says so, 77]. 77 accounts (`handle_execute_redemption`): [cranker (s,w),
 * market (w), registry (w), redemption (w), lpMint (w), escrow (w), vaultToken (w),
 * vaultAuthority, ledger (w), redeemerDest (w), tokenProgram, siblingLedger (w),
 * redeemerRentDest (w, == the recorded redeemer; #461)] (+ bound tail [13], [14]).
 */
export function buildEarnExecuteIxs(p: {
  programId: PublicKey;
  redeemer: PublicKey;
  market: PublicKey;
  registry: PublicKey;
  redemption: PublicKey;
  lpMint: PublicKey;
  escrow: PublicKey;
  vaultToken: PublicKey;
  vaultAuthority: PublicKey;
  ledger: PublicKey;
  redeemerDest: PublicKey;
  siblingLedger: PublicKey;
  domain: number;
  plan: OkPlan;
}): TransactionInstruction[] {
  const base = [
    { pubkey: p.redeemer, isSigner: true, isWritable: true },
    { pubkey: p.market, isSigner: false, isWritable: true },
    { pubkey: p.registry, isSigner: false, isWritable: true },
    { pubkey: p.redemption, isSigner: false, isWritable: true },
    { pubkey: p.lpMint, isSigner: false, isWritable: true },
    { pubkey: p.escrow, isSigner: false, isWritable: true },
    { pubkey: p.vaultToken, isSigner: false, isWritable: true },
    { pubkey: p.vaultAuthority, isSigner: false, isWritable: false },
    { pubkey: p.ledger, isSigner: false, isWritable: true },
    { pubkey: p.redeemerDest, isSigner: false, isWritable: true },
    { pubkey: WELL_KNOWN.tokenProgram, isSigner: false, isWritable: false },
    { pubkey: p.siblingLedger, isSigner: false, isWritable: true },
    // [12] redeemerRentDest (the redeemer's own SOL account). Devnet v2.1 (P2b H-1b): a Live non-bound
    // 77 requires THIS account to sign, so a third party cannot choose when someone else's
    // redemption executes. The redeemer is also the fee payer ([0] signs), so it is one signature
    // on the message either way; the flag is stated here so the list is correct on its own.
    { pubkey: p.redeemer, isSigner: true, isWritable: true },
  ];
  const keys = p.plan.tail ? withBoundVaultLpTail(TAG_EXECUTE_REDEMPTION, base, p.plan.tail.vaultLpState, p.plan.tail.lpPortfolio) : base;
  return [
    ...harvestIx({ programId: p.programId, cranker: p.redeemer, market: p.market, registry: p.registry, ledger: p.ledger, siblingLedger: p.siblingLedger, domain: p.domain }, p.plan),
    buildIx({ programId: p.programId, keys, data: encodeExecuteRedemption({ domain: p.domain }) }),
  ];
}

/**
 * AUD-S1-18: how far below the quote the payout floor stored on a request sits, in bps. The stored
 * floor binds EVERY later execution of the request (the program pays `max(wire, stored)`), the
 * redeemer's own included, and a request waits out the cooldown before it can execute. So it is
 * deliberately wide: it stops a third party (a bound vault's / Resolved 77 is permissionless) from
 * executing the request at an arbitrarily bad moment, without trapping the redeemer on ordinary NAV
 * drift during the cooldown. A payout below it is refused 117 and the shares stay escrowed
 * (cancel 81 returns them).
 */
export const EARN_REQUEST_FLOOR_BPS = 1_000n;

/**
 * The payout floor for a tag-76 request of a quoted payout: `quote * (10_000 - bps) / 10_000`, at
 * least 1 atom (the program refuses a zero floor). No quote => 1 atom (a floor that never binds;
 * the request is then no worse than the retired floorless form).
 */
export function earnRequestFloorAtoms(quoteAtoms: bigint | null | undefined, bps: bigint = EARN_REQUEST_FLOOR_BPS): bigint {
  if (bps < 0n || bps > 10_000n) throw new Error("floor bps must be 0..=10000");
  if (quoteAtoms === null || quoteAtoms === undefined || quoteAtoms <= 0n) return 1n;
  const f = (quoteAtoms * (10_000n - bps)) / 10_000n;
  return f > 0n ? f : 1n;
}

/**
 * What 77 would pay for `shares` at the vault's current pricing, or null when it cannot be priced:
 * a two-pot vault at its combined NAV over the registry's shares (exactly what 77 pays), otherwise
 * the backing NAV the program prices 75 / 77 against over the share supply.
 */
export function earnRequestQuoteAtoms(
  shares: bigint,
  s: { splitPot?: { navAtoms: bigint; totalShares: bigint } | null; backingNavAtoms?: bigint; lpSupply?: bigint },
): bigint | null {
  if (shares <= 0n) return null;
  if (s.splitPot && s.splitPot.totalShares > 0n) return (shares * s.splitPot.navAtoms) / s.splitPot.totalShares;
  if (s.backingNavAtoms !== undefined && s.lpSupply !== undefined && s.lpSupply > 0n && s.backingNavAtoms > 0n) {
    return (shares * s.backingNavAtoms) / s.lpSupply;
  }
  return null;
}

/**
 * The exit-cap quote accounts tag 76 reads (read-only, REQUIRED by the exit-cap wrapper; D1), for every
 * vault, bound or not: [8] market slab, [9] own backing ledger `["lp_backing_ledger", market, registryDomain
 * u16 LE]`, [10] sibling ledger (registryDomain ^ 1). Seeds: percolator-prog derive_lp_backing_ledger
 * (v16_program.rs:8954, LP_BACKING_LEDGER_SEED :1066); same list as percolator-sdk#806.
 */
export interface RequestRedeemQuoteAccounts {
  market: PublicKey;
  ledger: PublicKey;
  siblingLedger: PublicKey;
}

export function requestRedeemQuoteAccounts(p: { programId: PublicKey; market: PublicKey; domain: number }): RequestRedeemQuoteAccounts {
  return {
    market: p.market,
    ledger: deriveLpBackingLedger(p.programId, p.market, p.domain)[0],
    siblingLedger: deriveLpBackingLedger(p.programId, p.market, p.domain ^ 1)[0],
  };
}

/**
 * RequestRedeemLpShares (tag 76): [redeemer(s,w), registry(w), lpMint, redeemerLpAta(w), escrow(w),
 * redemption(w), tokenProgram, systemProgram, market, ownLedger, siblingLedger (last three read-only)] (percolator-prog handle_request_redeem_lp_shares).
 * Shared by useInsuranceLP.withdraw and the resolved "Finish now" batch (UX WP-8).
 * AUD-S1-18: always the v2.2 floored wire `[76, shares u128, min_payout u64, keeper_ok u8]` (26 B,
 * keeper_ok 0), never the floorless 17-byte form. Accepted by the deployed wrapper (aca02ba6
 * decodes the trailer; the request account is created 128 B instead of 112 B).
 */
export function buildRequestRedeemIx(p: {
  programId: PublicKey;
  redeemer: PublicKey;
  registry: PublicKey;
  lpMint: PublicKey;
  redeemerLpAta: PublicKey;
  escrow: PublicKey;
  redemption: PublicKey;
  shares: bigint;
  /** The payout floor stored on the request (> 0): {@link earnRequestFloorAtoms} of a quote. */
  minPayoutAtoms: bigint;
  /** D1: the exit-cap quote accounts [8..10]; see {@link requestRedeemQuoteAccounts}. */
  quote: RequestRedeemQuoteAccounts;
}): TransactionInstruction {
  if (p.minPayoutAtoms <= 0n) throw new Error("a tag-76 request needs a non-zero payout floor (AUD-S1-18)");
  return buildIx({
    programId: p.programId,
    keys: [
      { pubkey: p.redeemer, isSigner: true, isWritable: true },
      { pubkey: p.registry, isSigner: false, isWritable: true },
      { pubkey: p.lpMint, isSigner: false, isWritable: false },
      { pubkey: p.redeemerLpAta, isSigner: false, isWritable: true },
      { pubkey: p.escrow, isSigner: false, isWritable: true },
      { pubkey: p.redemption, isSigner: false, isWritable: true },
      { pubkey: WELL_KNOWN.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: WELL_KNOWN.systemProgram, isSigner: false, isWritable: false },
      { pubkey: p.quote.market, isSigner: false, isWritable: false },
      { pubkey: p.quote.ledger, isSigner: false, isWritable: false },
      { pubkey: p.quote.siblingLedger, isSigner: false, isWritable: false },
    ],
    data: encodeRequestRedeemLpSharesV22({ shares: p.shares, minPayoutAtoms: p.minPayoutAtoms, keeperOk: false }),
  });
}

/**
 * Wrapper 5544302a: on a Resolved market at terminal-flat, a bound vault's 77 refuses 84
 * (VaultLpHarvestPending) until tag 78 has absorbed the STRAY pot backing (the vault LP's
 * claim-originated payout recycled at 101), which the app does not decode. The simulate-first
 * send answers it: the first attempt is simulated before any prompt; on a pre-sign 84 the same
 * transaction is rebuilt with 78 in front and sent once more (still one wallet prompt).
 */
export async function sendWithHarvestOn84<T>(p: {
  build: (forceHarvest: boolean) => Promise<TransactionInstruction[]>;
  send: (ixs: TransactionInstruction[]) => Promise<T>;
  isHarvestPendingRefusal: (e: unknown) => boolean;
}): Promise<T> {
  try {
    return await p.send(await p.build(false));
  } catch (e) {
    if (!p.isHarvestPendingRefusal(e) || isRefusedAfterSigning(e)) throw e;
    return p.send(await p.build(true));
  }
}

/**
 * Run `attempt` (which re-reads state and rebuilds its tx); if it is refused BEFORE signing with
 * what `isVersionRefusal` recognises (wrapper 91 / 25 around the matcher-sync upgrade cutover),
 * drop the cached program-version detection and run it ONCE more. Only pre-sign refusals qualify,
 * so nothing is ever sent twice.
 */
export async function sendWithUpgradeRetry<T>(attempt: () => Promise<T>, isVersionRefusal: (e: unknown) => boolean): Promise<T> {
  try {
    return await attempt();
  } catch (e) {
    if (!isVersionRefusal(e) || isRefusedAfterSigning(e)) throw e;
    invalidateUpgradeDetection();
    return attempt();
  }
}

/** The plan with 78 forced in front (bound vault only; the tail is needed for 78's accounts). */
export function withForcedHarvest(plan: EarnTxPlan, force: boolean): EarnTxPlan {
  if (!force || !plan.ok || !plan.tail) return plan;
  return { ...plan, prependHarvest: true };
}
