/** The rules of the Core this build serves. A manifest of another Core is refused: every figure and every early refusal on screen would be the wrong program's. */
import type { CoreRules } from "@percolator/lean";

export type { CoreRules };
export const CORE_RULES: CoreRules = "rewrite-v1";
export function assertCoreRules(manifest: unknown): void {
  const m = (manifest as { coreRules?: unknown } | null)?.coreRules;
  if (m !== CORE_RULES) throw new Error(`The deployment manifest says coreRules ${JSON.stringify(m ?? null)}, this build was made for "${CORE_RULES}"`);
}
