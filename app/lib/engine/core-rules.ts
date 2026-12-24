/**
 * Which rules the Core behind this build runs (`NEXT_PUBLIC_LEAN_CORE_RULES`): "leg-v1" (default) judges each position on its own,
 * "portfolio-v1" judges the account and each position. It only changes what the app says and refuses early; every rule is enforced on chain.
 * Type-only SDK import: lib/engine/loader is the only module that pulls the SDK in.
 */
import type { CoreRules } from "@percolator/lean";

export type { CoreRules };

export function parseAppCoreRules(v: string | undefined, name = "NEXT_PUBLIC_LEAN_CORE_RULES"): CoreRules {
  const s = v?.trim();
  if (!s) return "leg-v1";
  if (s === "leg-v1" || s === "portfolio-v1") return s;
  throw new Error(`${name} must be "leg-v1" or "portfolio-v1", not "${s}"`);
}

// the literal process.env.NEXT_PUBLIC_… read is what Next inlines into the browser bundle
export const coreRules = (): CoreRules => parseAppCoreRules(process.env.NEXT_PUBLIC_LEAN_CORE_RULES);
/** a manifest that names its rules must name the ones this build was made for: otherwise every early refusal and every liquidation figure on screen would be the wrong program's */
export function assertCoreRules(manifest: unknown, rules: CoreRules = coreRules()): void {
  const m = (manifest as { coreRules?: unknown } | null)?.coreRules;
  if (m !== undefined && m !== rules) throw new Error(`The deployment manifest says coreRules ${JSON.stringify(m)}, this build was made for "${rules}" (NEXT_PUBLIC_LEAN_CORE_RULES)`);
}
export const isPortfolioRules = (rules: CoreRules = coreRules()): boolean => rules === "portfolio-v1";

/**
 * The Earn program has its own version (`NEXT_PUBLIC_LEAN_EARN_RULES`): the upgraded Core is deployed first, Earn stays what it was. Unset = today's
 * Earn. On the upgraded Core today's Earn is exit-only: there anybody can end a withdrawal batch, and today's Earn protects the money of
 * that batch for a few seconds only.
 */
export const earnRules = (): CoreRules => parseAppCoreRules(process.env.NEXT_PUBLIC_LEAN_EARN_RULES, "NEXT_PUBLIC_LEAN_EARN_RULES");
export const EARN_EXIT_ONLY = "New deposits are closed. You can still withdraw, but collect as soon as it is ready: a known weakness lets someone else take money that is left waiting.";
export const earnExitOnly = (core: CoreRules = coreRules(), earn: CoreRules = earnRules()): boolean => core === "portfolio-v1" && earn === "leg-v1";

/** portfolio-v1: the Core refuses a deposit on a vault receipt that has a queued exit (error 515); these are said before anything is signed */
export const VAULT_DEPOSIT_QUEUED = "You have a withdrawal queued. Deposits reopen once you have completed it.";
/** Earn holds ONE receipt in the liquidity vault for everyone, so any open exit batch closes every Earn deposit */
export const EARN_DEPOSIT_QUEUED = "Deposits reopen when the current exit batch closes";
export const vaultDepositBlocked = (pendingWithdrawShares: bigint | undefined, rules: CoreRules = coreRules()): boolean =>
  rules === "portfolio-v1" && (pendingWithdrawShares ?? 0n) > 0n;
