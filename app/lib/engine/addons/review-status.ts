/**
 * Security-review status of each add-on program the app is wired to (as of 14 Dec 2026 ~22:05 GMT; source: the lane ledger entries of the
 * councils named below). The UI shows it next to the add-ons: they run on devnet / local only and are NOT cleared for real funds.
 * Update this table with every re-pin (the SDK tarball in app/vendor + the stack manifest ELF hashes) and with every council result.
 */
/** passed = a plain council PASS on the exact ELF the stack deploys; beta-accepted = a council verdict short of a plain pass that the owner accepted for the beta bar (PROC-039): not cleared for real funds */
export type ReviewState = "not-passed" | "passed-with-notes" | "beta-accepted" | "passed" | "no-custom-program";
export interface AddonReview { addon: string; label: string; elf: string; state: ReviewState; council: string; note: string }

export const ADDON_REVIEWS: readonly AddonReview[] = [
  { addon: "launcher", label: "Create a market (launcher v10)", elf: "see stack manifest", state: "not-passed", council: "lean-launcher-r2 (FAIL 5.8) on an earlier revision; none recorded for the current one", note: "Activate does not check the quote feed; BindVault accepts a vault with no shares. Fix round pending." },
  { addon: "earn", label: "Earn vault (EarnTranche v6f)", elf: "8b17accc (stack manifest pin)", state: "passed", council: "lean-earn-r8 PASS 8.0, 0 vetoes (3/3 would ship) on the ELF 8b17accc that the stack deploys", note: "Passed on a test network only. Disclosed: an outside LP's forfeit windfall can dilute a class (LOW); vaults whose PV holds open trades are not supported in this app yet." },
  { addon: "stake", label: "Stake into a buffer pool", elf: "Toly's InsuranceModule", state: "no-custom-program", council: "none needed", note: "No program of ours: Toly's own module, unmodified." },
  { addon: "custody", label: "Position NFTs (PositionCustody v7.x)", elf: "071321fc (stack manifest pin)", state: "beta-accepted", council: "lean-custody-r13 FAIL 7.2, 0 vetoes (3/3 would ship, not a plain PASS) on the ELF 071321fc that the stack deploys; accepted for the beta", note: "Not a plain pass: a sale is protected by the committed snapshot, prices and deadline (the app checks every offer on its own read), and residual risks are disclosed in the spec (a market's oracle or insurance authority can still move a position's price)." },
  { addon: "funding", label: "Funding rate (FeedRelay v3)", elf: "see stack manifest", state: "not-passed", council: "none on this revision (lean-feedrelay-r1 judged the r1 program: PASS WITH NOTES 7.6)", note: "FeedRelay v3 has no recorded council result. Fixes since then are committed; the recheck is pending." },
  { addon: "limits", label: "Leverage limits and trading (RiskController v8)", elf: "see stack manifest", state: "not-passed", council: "lean-risk-r3 (FAIL 5.6) on an earlier revision; none recorded for the current one", note: "Rare cases can refuse a close; see the limits panel." },
] as const;

export const reviewFor = (addon: string): AddonReview | undefined => ADDON_REVIEWS.find((r) => r.addon === addon);
/** nothing here is cleared for real funds until every program-backed add-on has a plain PASS on its exact ELF (never inferred from "with notes" or "accepted for beta") */
export const clearedForRealFunds = (): boolean => ADDON_REVIEWS.every((r) => r.state === "no-custom-program" || r.state === "passed");
/** add-ons with a program of ours that has no plain council PASS (what the beta banner counts) */
export const notPlainlyPassed = (): readonly AddonReview[] => ADDON_REVIEWS.filter((r) => r.state !== "passed" && r.state !== "no-custom-program");
