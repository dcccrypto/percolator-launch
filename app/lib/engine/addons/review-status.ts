/**
 * Security-review status of each add-on program the app is wired to (as of 14 Dec 2026 ~22:05 GMT; source: the lane ledger entries of the
 * councils named below). The UI shows it next to the add-ons: they run on devnet / local only and are NOT cleared for real funds.
 * Update this table with every re-pin (the SDK tarball in app/vendor + the stack manifest ELF hashes) and with every council result.
 */
export type ReviewState = "not-passed" | "passed-with-notes" | "no-custom-program";
export interface AddonReview { addon: string; label: string; elf: string; state: ReviewState; council: string; note: string }

export const ADDON_REVIEWS: readonly AddonReview[] = [
  { addon: "launcher", label: "Create a market (launcher v10)", elf: "see stack manifest", state: "not-passed", council: "lean-launcher-r2 (FAIL 5.8) on an earlier revision; none recorded for the current one", note: "Activate does not check the quote feed; BindVault accepts a vault with no shares. Fix round pending." },
  { addon: "earn", label: "Earn tranches (not available at this revision)", elf: "see stack manifest", state: "not-passed", council: "lean-earn-r1 (FAIL 3.4) on an earlier revision; none recorded for the current one", note: "A 1-unit burn can freeze a share class; a dust deposit can re-lock every exit. Fixed version not committed yet." },
  { addon: "stake", label: "Stake into a buffer pool", elf: "Toly's InsuranceModule", state: "no-custom-program", council: "none needed", note: "No program of ours: Toly's own module, unmodified." },
  { addon: "custody", label: "Position NFTs (not available at this revision)", elf: "see stack manifest", state: "not-passed", council: "lean-custody-r3 (FAIL 5.6) on an earlier revision; none recorded for the current one", note: "The sale guard does not pin locked margin, so the app only sells flat positions." },
  { addon: "funding", label: "Funding rate (FeedRelay v3)", elf: "see stack manifest", state: "not-passed", council: "none on this revision (lean-feedrelay-r1 judged the r1 program: PASS WITH NOTES 7.6)", note: "FeedRelay v3 has no recorded council result. Fixes since then are committed; the recheck is pending." },
  { addon: "limits", label: "Leverage limits and trading (RiskController v8)", elf: "see stack manifest", state: "not-passed", council: "lean-risk-r3 (FAIL 5.6) on an earlier revision; none recorded for the current one", note: "Rare cases can refuse a close; see the limits panel." },
] as const;

export const reviewFor = (addon: string): AddonReview | undefined => ADDON_REVIEWS.find((r) => r.addon === addon);
/** nothing here is cleared for real funds until every program-backed add-on has a plain PASS on its exact ELF (never inferred from "with notes") */
export const clearedForRealFunds = (): boolean => ADDON_REVIEWS.every((r) => r.state === "no-custom-program");
