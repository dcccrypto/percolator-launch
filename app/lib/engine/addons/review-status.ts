/**
 * Security-review status of each add-on program the app is wired to (as of 19 Dec 2026; source: the lane ledger entries of the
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
  { addon: "custody", label: "Position NFTs (PositionCustody v7.x)", elf: "see stack manifest (devnet pin df831cf6)", state: "beta-accepted", council: "lean-custody-r17 (#12 at 61a42c6d) FAIL 7.8, 3/3 seats PASS, no veto; landed as b1c6bd03 under PROC-042 (round cap); accepted for the beta", note: "Not a plain pass: a sale is protected by the committed snapshot, prices and deadline (the app checks every offer on its own read), and residual risks are disclosed in the spec (a market's oracle or insurance authority can still move a position's price)." },
  { addon: "funding", label: "Funding rate (FeedRelay v3)", elf: "see stack manifest", state: "not-passed", council: "none on this revision (lean-feedrelay-r1 judged the r1 program: PASS WITH NOTES 7.6)", note: "FeedRelay v3 has no recorded council result. Fixes since then are committed; the recheck is pending." },
  { addon: "limits", label: "Leverage limits and trading (RiskController v8c)", elf: "54f02ed6 on program 46pAXGyo8y5YwvREtgrdoE4bMBNfXxgu8t7cRUH8DFWn", state: "not-passed", council: "lean-risk-r3 (FAIL 5.6) on an earlier revision; none recorded for v8c", note: "The LP-anchor design is awaiting the owner's decision; Enable trading needs the market's launcher record." },
  { addon: "bufferTranche", label: "Buffer deposit with a first-loss creator share (BufferTranche v7)", elf: "b12eb1bc (stack manifest pin)", state: "beta-accepted", council: "lean-buffertranche-r13 FAIL 7.4, 0 vetoes, 3/3 would ship, not a plain PASS; landed as percolator-lean#8 6d01bec8 (PROC-043); accepted for the beta", note: "Not a plain pass. The program's own risk text is shown in full before every deposit: the creator's first-loss share is not a promise that no depositor loses anything, exits can be refused or delayed, and the program's upgrade authority is a trust dependency." },
  { addon: "ltv", label: "Long-tail vault (LongTailVault)", elf: "see stack manifest", state: "not-passed", council: "none accepted", note: "Its security review has not been accepted. The app has no flow for it and does not get one." },
] as const;

export const reviewFor = (addon: string): AddonReview | undefined => ADDON_REVIEWS.find((r) => r.addon === addon);
/** nothing here is cleared for real funds until every program-backed add-on has a plain PASS on its exact ELF (never inferred from "with notes" or "accepted for beta") */
export const clearedForRealFunds = (): boolean => ADDON_REVIEWS.every((r) => r.state === "no-custom-program" || r.state === "passed");
/** add-ons with a program of ours that has no plain council PASS (what the beta banner counts) */
export const notPlainlyPassed = (): readonly AddonReview[] => ADDON_REVIEWS.filter((r) => r.state !== "passed" && r.state !== "no-custom-program");

/** the words for each state, on every page that shows one */
export const STATE_TEXT = { "not-passed": "security review not passed", "passed-with-notes": "reviewed, fixes pending recheck", "beta-accepted": "reviewed, not a plain pass, accepted for the beta", passed: "security review passed", "no-custom-program": "no program of ours" } as const;
