/**
 * Security-review status of each add-on program the app is wired to (24 Dec 2026: every program was rewritten for the new engine and none of
 * the earlier council results carries over). The UI shows it next to the add-ons: they run on devnet / local only and are NOT cleared for real funds.
 * Update this table with every re-pin (the SDK tarball in app/vendor + the stack manifest ELF hashes) and with every council result.
 */
/** passed = a plain council PASS on the exact ELF the stack deploys; beta-accepted = a council verdict short of a plain pass that the owner accepted for the beta bar (PROC-039): not cleared for real funds */
export type ReviewState = "not-passed" | "passed-with-notes" | "beta-accepted" | "passed" | "no-custom-program";
export interface AddonReview { addon: string; label: string; elf: string; state: ReviewState; council: string; note: string }

export const ADDON_REVIEWS: readonly AddonReview[] = [
  { addon: "launcher", label: "Create a market (Launcher v11)", elf: "see stack manifest", state: "not-passed", council: "none on this revision", note: "Rewritten for the new engine; its security review is not finished." },
  { addon: "custody", label: "Position NFTs (PositionCustody)", elf: "see stack manifest", state: "not-passed", council: "none on this revision", note: "Rewritten for the new engine; its security review is not finished. The app checks every sale offer on its own read before signing." },
  { addon: "funding", label: "Prices and funding (FeedRelay v3)", elf: "see stack manifest", state: "not-passed", council: "none on this revision", note: "Changed for the new engine; its security review is not finished." },
  { addon: "limits", label: "Leverage limits and liquidity (RiskController v9)", elf: "see stack manifest", state: "not-passed", council: "none on this revision", note: "Rewritten for the new engine; its security review is not finished." },
  { addon: "bufferTranche", label: "Market buffer with a first-loss creator share (BufferTranche v8)", elf: "see stack manifest", state: "not-passed", council: "none on this revision", note: "Rewritten for the new engine; its security review is not finished." },
  { addon: "ltv", label: "Long-tail vault (LongTailVault)", elf: "see stack manifest", state: "not-passed", council: "none accepted", note: "Its security review has not been accepted. The app has no flow for it and does not get one." },
] as const;

export const reviewFor = (addon: string): AddonReview | undefined => ADDON_REVIEWS.find((r) => r.addon === addon);
/** nothing here is cleared for real funds until every program-backed add-on has a plain PASS on its exact ELF (never inferred from "with notes" or "accepted for beta") */
export const clearedForRealFunds = (): boolean => ADDON_REVIEWS.every((r) => r.state === "no-custom-program" || r.state === "passed");
/** add-ons with a program of ours that has no plain council PASS (what the beta banner counts) */
export const notPlainlyPassed = (): readonly AddonReview[] => ADDON_REVIEWS.filter((r) => r.state !== "passed" && r.state !== "no-custom-program");

/** the words for each state, on every page that shows one */
export const STATE_TEXT = { "not-passed": "security review not passed", "passed-with-notes": "reviewed, fixes pending recheck", "beta-accepted": "reviewed, not a plain pass, accepted for the beta", passed: "security review passed", "no-custom-program": "no program of ours" } as const;
