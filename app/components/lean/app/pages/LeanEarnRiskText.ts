/* generated from docs/lean-beta/risk-disclosures.md (percolator-lean spec links at 00cc9e17): text kept as written, inline **bold**, *italic*, `code` and [links](url) rendered by Inline */
export const READ_FIRST = "**Read this first.** The Lean beta runs on a test network. Nothing is deployed on mainnet. The engine is labelled \"Educational & Research Software, Not Audited for Production Use\"; no independent security audit is recorded. The beta's add-on reviews are internal, and a text-only acceptance (PROC-039) is **not** a formal plain pass. Never put in money you cannot lose.";
export const LINK_BASES = "Link bases: [R] = [engine README](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md) \u00b7 [P] = [PROOFS.md](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/PROOFS.md) \u00b7 [I] = [INVARIANTS.md](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/INVARIANTS.md) \u00b7 [RC] = [risk spec](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md) \u00b7 [BT] = [BufferTranche design](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md) \u00b7 [FR] = [FeedRelay spec](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md) \u00b7 [NFT] = [custody spec](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/nft-custody-spec.md) \u00b7 [LTV] = [LongTailVault spec](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/ltv-spec.md) \u00b7 [STK] = [StakeBuffer README](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/stake-buffer/README.md).";
export const RISK_SECTIONS: { title: string; items: [number, string][] }[] = [
 {
  "title": "Status of the add-ons",
  "items": [
   [
    1,
    "EarnTranche: formal PASS (8.0), low notes only. Others are not formal passes."
   ],
   [
    2,
    "PositionCustody: beta accepted (not a formal pass); the prose lock is lexical and the test-network precompile fee is ASSUMED. [custody README](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/e2e/out/custody-v7-evidence-README.md)"
   ],
   [
    3,
    "FeedRelay: beta accepted (not a formal pass); lock limits are stated in the spec. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L567-L586)"
   ],
   [
    4,
    "BufferTranche: beta accepted (not a formal pass); a third review round is blocked. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md)"
   ],
   [
    5,
    "Launcher: conditional for the beta; no substantive item open."
   ],
   [
    6,
    "RiskController v8: conditional for the beta; the LP lock design (option B) is chosen but not merged (PR #31), and devnet runs the earlier build (v8c). [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L117-L166)"
   ],
   [
    7,
    "LongTailVault: **not accepted and not offered in the beta**. [LTV](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/ltv-spec.md)"
   ],
   [
    8,
    "Wording is to be fixed in one docs pass before mainnet; a misleading statement about money or payouts counts as substantive, not wording."
   ]
  ]
 },
 {
  "title": "Engine and proofs",
  "items": [
   [
    9,
    "The engine does not promise that the oracle is honest; only its speed is limited. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L17)"
   ],
   [
    10,
    "Nothing above maintenance margin is ring-fenced: a loss on one market can use collateral that backs another. Use a separate account for a market you do not trust. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L18)"
   ],
   [
    11,
    "Nobody has to take the other side of your close on a live market. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L19)"
   ],
   [
    12,
    "Block producers can reorder transactions; exits from a dead market assume your transaction gets into a block. [I](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/INVARIANTS.md#L25)"
   ],
   [
    13,
    "A market maker you opted into is not promised to give a good price, and its fill is not tied to your signed limit price in the all-sequences proof. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L21)"
   ],
   [
    14,
    "The fee recipient of a market is not promised to be fair; check it before trading. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L22)"
   ],
   [
    15,
    "Some proofs cover one instruction or one transaction, not all sequences: price-move direction and funding cap; liquidation trigger and fee; one-transaction withdrawal; \"paid in full when the pot covers it\". [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#what-each-sentence-rests-on)"
   ],
   [
    16,
    "Wind-down: single-leg progress and bounded termination are proven; the link to whole traces is still pending. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L132)"
   ],
   [
    17,
    "The Lean kernel, the lean-svm runtime and the sBPF compiler are trusted and outside the theorems; SHA-256 second-preimage resistance and Ed25519 unforgeability are assumed. [P](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/PROOFS.md#L67-L68)"
   ],
   [
    18,
    "Program upgrade authorities sit outside the theorems until they are burned; the \"no admin\" promises need the burn. [P](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/PROOFS.md#L70)"
   ],
   [
    19,
    "A rug market can drain your shared free collateral and trigger a solvent liquidation in a healthy market. [I](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/INVARIANTS.md#L20)"
   ],
   [
    20,
    "100% of trade fees go to the market's reward recipient, which is set at creation by whoever creates it. [I](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/INVARIANTS.md#L19)"
   ]
  ]
 },
 {
  "title": "Price and cost limits",
  "items": [
   [
    21,
    "An empty market snaps to a new price in one step. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L76)"
   ],
   [
    22,
    "The speed limit caps how fast the mark moves, not whether it equals the true price. [R](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#L76)"
   ],
   [
    23,
    "If the price is older than the market's staleness limit, opens and liquidations stop and anyone can wind the market down. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L10-L13)"
   ],
   [
    24,
    "TESTED on devnet: the sponsored BTC feed posts every one to two minutes and arrives 55 to 83 seconds old, against a 60-second relay limit, so updates fit a window of a few seconds, the mark moves in steps, and a market can be wound down if it is not cranked in time. (hosted-devnet findings F4, F14)"
   ],
   [
    25,
    "TESTED on devnet: if the keeper stops, mark and funding freeze while the page may still show the last funding rate. (F5)"
   ],
   [
    26,
    "TESTED on devnet: only the BTC feed was fresh; markets on SOL or ETH feeds could not trade. (F3)"
   ],
   [
    27,
    "TESTED on devnet: a round trip on a fresh, thin market cost about 2.0% of notional (entry premium 1.89%) against a 0.1% displayed fee because of an unitemised spread. (F9; worked example in the [trader guide](/earn/risk#trader-guide))"
   ],
   [
    28,
    "TESTED: a market's capacity can be a small fraction of what the form suggests (LP 1,000 USDC gives about 0.0217 BTC per side); the default order size was once refused for capacity. (F2)"
   ],
   [
    29,
    "TESTED: a close made by a wind-down used to be missing from trade history; it is now shown as \"closed by wind-down\". (F15)"
   ],
   [
    30,
    "The free public devnet RPC rate-limits the app (429 on about 1 in 6 answers when connected); launch and enable-trading can stall on it. A keyed RPC is needed for a hosted app. (F1)"
   ],
   [
    31,
    "The price relay accepts only Pyth push feeds; it gives no Toly vault or AMM liquidity. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L81)"
   ],
   [
    32,
    "A raw DEX pool price is less manipulation-resistant than Pyth; whether the smoothing is enough for long-tail markets is UNRESOLVED. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L90-L91)"
   ],
   [
    33,
    "An upgrade of the FeedRelay program can change what it writes; the upgrade authority must be frozen or timelocked, and that is not done. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L87)"
   ],
   [
    34,
    "FeedRelay's prose-lock checker does not see some constructions (string joins, some regex cases); and funding bounds fitted to simulations are not claimed. [FR](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/feed-relay-spec.md#L567-L586)"
   ]
  ]
 },
 {
  "title": "RiskController (LP lock, option B)",
  "items": [
   [
    35,
    "Option B is a draft PR (percolator-lean #31) and is not merged; devnet runs the earlier build. Rules below apply once it is deployed. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L117-L133)"
   ],
   [
    36,
    "While any holder record is open on an ACTIVE market, **100% of LP principal is locked, with no time limit, however small the record** (refusal 1036). [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L155-L163)"
   ],
   [
    37,
    "TESTED: one atom is enough to lock a 2,000 USDC LP; the earlier build would have allowed 1,998.99 (99.94%, a model figure) out. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L155-L160)"
   ],
   [
    38,
    "TESTED: the cost of holding that lock is one open and close of 1 atom (2 USDC atoms) plus 1,447,680 lamports of record rent that no instruction reclaims. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L158-L160)"
   ],
   [
    39,
    "Every RiskController LP is affected, not only creators. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L163)"
   ],
   [
    40,
    "The option-B guard lifts only when all records close, or the market is in wind-down, resolved or closed (in wind-down the stress lock still applies); whether wind-down should release it (it does for plain LPs, not for LongTailVault) is an open product decision. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L127-L131)"
   ],
   [
    41,
    "The stress size cannot be lowered while records are open. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L135)"
   ],
   [
    42,
    "The trader's \"close with no deposit\" promise holds only inside the *risk window*, a precise conjunction of conditions that depends on other holders' hand-offs and pending LP gains; outside it a close can be refused (107) and the trader may wait, trade peer to peer, or use wind-down. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L50-L100)"
   ],
   [
    43,
    "Measured edge of the window at the default 20% stress: about +20.6% (price rising) and −22.8% (price falling) in the model; funding alone can use up the band in about 17 hours at a 10%/8h cap and about 7 days at 1%/8h. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L200-L213)"
   ],
   [
    44,
    "The lock's guarantee covers an anchor with no later open, uncovered fill or hand-off; a later open is a new anchor and a holder inside the old band may fall outside the new one. This is NOT CLAIMED. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L148-L154)"
   ],
   [
    45,
    "The guard being on every withdrawal path, and the step from the model's ledger to the chain's rounding, are TESTED, not proved. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L151-L154)"
   ],
   [
    46,
    "ASSUMED: the long and short record totals equal the sum of the open records; the market status byte cannot be forged; wind-down as an escape adds nothing the earlier build did not allow. (rc-option-b RESULT, ASSUMED list)"
   ],
   [
    47,
    "UNRESOLVED: one test-mutant (loss term on the wrong quantity) no longer has a test that catches it under option B; its property is proved in the kernel but checked on chain only on the earlier build. (rc-option-b RESULT)"
   ],
   [
    48,
    "The earlier build (v8c) and LongTailVault v7 (#13) have a hole: if spread is below twice the trade fee, a creator could move LP money to itself with open-and-close loops. Option B closes it for new markets (`2 × fee ≤ spread`, refusal 1023). TESTED at a deliberately bad setting (fee 0.5%, spread 0): LP lost 22.50 of 2,000 in 3 loops. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L140-L147)"
   ],
   [
    49,
    "A same-side holder's exit may need LP capital the LP does not have; the window cannot be widened without more LP capital. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L219-L221)"
   ],
   [
    50,
    "A holder's top-up size for the one-atom dust case is set on chain; no bound is proved. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L301-L316)"
   ],
   [
    51,
    "The chain does not enforce one risk controller per market; a creator can set up a second, and clients must treat that as \"do not trade\". Creator honesty is not claimed. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L423-L443)"
   ],
   [
    52,
    "Retired RiskController program ids that predate v8c accept a stranger's set-up; the app reads only the current id. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L423)"
   ]
  ]
 },
 {
  "title": "BufferTranche",
  "items": [
   [
    53,
    "The creator-junior-first order is Core's ledger only; it is not a promise that no staker loses, and not protection against issuer powers. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L81)"
   ],
   [
    54,
    "A staker can exit after a loss is visible but before Core charges it and escape their share of the excess; the stakers who stay carry it, and the last to stay can lose everything. PROVEN bound for the leaver; TESTED example. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L172-L177)"
   ],
   [
    55,
    "Direct stakers on the same pool can leave instantly and are never counted as protection. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L188)"
   ],
   [
    56,
    "With a freeze authority on the collateral token (USDC has one), an issuer move or burn out of the dex vault is a loss that bypasses the junior and lands on whoever withdraws last. ASSUMED token-program behaviour, not run on chain. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L314-L329)"
   ],
   [
    57,
    "Whoever holds the BufferTranche upgrade authority can sign as the tranche and withdraw its receipt's shares. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L342)"
   ],
   [
    58,
    "Exits can be refused for a dust payout (1077), a frozen account, a missed window (start over with a full delay), or rounding (up to one pool share). [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L308-L344)"
   ],
   [
    59,
    "A deposit is priced at the loss Core has already charged, not at a visible but uncharged loss; a price guard refuses later deposits that would mint under 99.99% of value (1090). [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L352-L353)"
   ],
   [
    60,
    "The creator's junior can be held for the market's life by one open position; release needs a notice. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L158)"
   ],
   [
    61,
    "Stakers' gain share can be 0; the first deposit leaves 1,000 atoms on dead shares. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L355-L356)"
   ],
   [
    62,
    "CI does not run any BufferTranche end-to-end test itself; those runs are by the builders and reviewers. [BT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md#L376)"
   ]
  ]
 },
 {
  "title": "EarnTranche, Stake",
  "items": [
   [
    63,
    "Settlement of a matured batch by others is ASSUMED from upstream source; the vault's own exit gate can still refuse a payment and is not covered by the proofs. (EarnTranche.lean header)"
   ],
   [
    64,
    "EarnTranche has no companion spec page of its own; its limits are in the code header and the acceptance record."
   ],
   [
    65,
    "Stake is Toly's InsuranceModule pool, unmodified and not re-proved here; staked funds can be lost if the market's losses use up the creator's stake, bonds and Earn deposits. [STK](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/stake-buffer/README.md)"
   ]
  ]
 },
 {
  "title": "PositionCustody (position NFT)",
  "items": [
   [
    66,
    "A priced sale can be made to fail by a write to the account between snapshot and landing (993). [NFT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/nft-custody-spec.md#L107)"
   ],
   [
    67,
    "A griefer who deposits 1 unit before each retry can delay close and the rent refund for as long as they keep doing it. [NFT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/nft-custody-spec.md#L96)"
   ],
   [
    68,
    "An oracle authority of a leg's market can move its price after a sale; sale checks do not look at authorities. [NFT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/nft-custody-spec.md#L173-L183)"
   ],
   [
    69,
    "The sale commitment does not include margin health beyond the mark, the ADL scale, the realised-pool backing of profit, or events after the sale. [NFT](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/nft-custody-spec.md#L174)"
   ],
   [
    70,
    "Custody tests ran against Core `d8dee78`, not the spec's Core pin `a653dcf`. [custody README](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/e2e/out/custody-v7-evidence-README.md)"
   ]
  ]
 },
 {
  "title": "Launcher and BetaGate",
  "items": [
   [
    71,
    "The Launcher's own correctness, creator honesty and one-config-per-market are not claimed. [RC](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L443)"
   ],
   [
    72,
    "A launched market's reward recipient is a launcher account, not the creator; the creator gets the remainder of each Distribute. Fees, margins and the recipient cannot change after launch. [Launcher.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/Companions/Launcher.lean#L10-L12)"
   ],
   [
    73,
    "The price-relay halt switch is held by the protocol owner (production: a multisig), not by creators. [Launcher.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/Companions/Launcher.lean#L2401)"
   ],
   [
    74,
    "The form accepts a staleness of 300 slots, but an adapter-class launch is refused below 316 (1095). [Launcher.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/Companions/Launcher.lean#L708)"
   ],
   [
    75,
    "The create form does not check the spread-over-twice-fee rule; the program refuses a breach (1023) after you sign. (option B)"
   ],
   [
    76,
    "The deployed BetaGate caps and the deployed launcher-config percentages are not published in the sources behind these docs."
   ],
   [
    77,
    "The devnet launcher config changed (buffer delay 300 to 0) so that markets can carry a tranche; markets of the old config no longer appear in the app's list."
   ]
  ]
 },
 {
  "title": "LongTailVault (excluded)",
  "items": [
   [
    78,
    "Not accepted (FAIL 6.0, one veto) and not offered. Its spec is creator-only, with a full lock while any holder record is open (one atom held through the risk controller locks the creator's whole vault for under 1 USD). [LTV](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/ltv-spec.md#L14-L27)"
   ],
   [
    79,
    "Open items before outside money: junior withdrawal has no cooldown and a larger unbooked loss could pass (R30f); an exit during a relay halt is priced at the frozen mark (R27). [LTV](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/ltv-spec.md#L138-L152)"
   ]
  ]
 },
 {
  "title": "Infrastructure and app",
  "items": [
   [
    80,
    "History needs an indexer; trade history shows only when the indexer URL is set. The faucet button exists only on devnet and only when the operator enables it."
   ],
   [
    81,
    "The app shows the older \"your stake covers losses first\" text on some pages; the newer text says stake can be lost. If they differ, the newer text is right. (`app/lib/stake-copy.ts`)"
   ],
   [
    82,
    "The BufferTranche panel's deposit text \"pays for losses that nobody else covers\" is broader than the BufferTranche design's own list of staker risks (items 53 to 58); read those. (`BufferTranchePanel.tsx`)"
   ],
   [
    83,
    "Some refusals have no plain text in the app yet (for example the LP-lock codes 1029, 1035, 1036, 1037, and Core 114, 116, 117, 130); they show as \"refused: name (code)\"."
   ]
  ]
 }
];
