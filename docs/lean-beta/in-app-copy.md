# In-app copy alignment (Lean beta)

Short strings for the Lean devnet app, checked against `percolator-launch` PR 4127 (`1c1fee9d`). **This lane did not edit app code.** Every row below states whether PR 4127 already ships the matching copy (**IN PR 4127**) or proposes an update (**SUGGESTED**).

Wording rules: short, plain words, no hype, no dashes as punctuation, and say plainly that it is devnet with test money.

## Global and review status

| ID | Where | String | Status | Matches |
|---|---|---|---|---|
| G1 | Risk page lead (`LeanEarnRiskText.ts`) | This is beta software on a test network. Nobody outside the project has audited it, and the security review of the newest add-on programs is not finished. Never put in money you cannot lose. | IN PR 4127 | risk-disclosures |
| G2 | Review label while unreviewed (`review-status.ts`) | security review not passed yet | IN PR 4127 | README, risk-disclosures |
| G3 | Excluded add-on (`LeanEarn.tsx`) | Not offered in this beta. Its security review has not been accepted, so this app does not offer it. | IN PR 4127 | lp-guide §1 |

## Launch and creator

| ID | Where | String | Status | Matches |
|---|---|---|---|---|
| C1 | Create subtitle (`LeanCreate.tsx`) | Pick a token, set the dials, launch. Open for trading in about a minute. | IN PR 4127 | creator-guide §1 |
| C2 | User-token block (`plans.ts`) | Markets run on BTC, SOL and ETH for now. Other tokens are not open yet. | IN PR 4127 | creator-guide §1 |
| C3 | Pre-flight LP lock (`lp-withdraw.ts`) | You can take your liquidity back whenever nobody has an open position on the market. While someone does, all of it stays in, with no time limit. Records left behind by finished positions can hold it a few minutes longer. | IN PR 4127 | creator-guide §3, lp-guide §2 |
| C4 | Fee split (`CreateMarketPanel.tsx`) | you {c}% · protocol {p}% · loss buffer {b}% | IN PR 4127 | creator-guide §4 |
| C5 | Stale feed on launch (`flows.ts`) | The price feed has not updated in the last 60 seconds, so this step was refused and nothing was changed. The feed updates on its own: press Finish launch again in a minute. | IN PR 4127 | troubleshooting |
| C6 | Lagging-mark creator note (on `/create` Good to know) | On devnet (BTC, ETH, and SOL), the mark moves in small steps and can lag the live price, so traders can open against your pool while it catches up. | SUGGESTED | lp-guide §2, risk-disclosures #13 |

## Trader and refusals

| ID | Where | String | Status | Matches |
|---|---|---|---|---|
| T1 | Unpaid gain rule (`LeanEarnRiskText.ts`) | A gain that has not been paid yet cannot be withdrawn and does not count towards a new position. | IN PR 4127 | trader-guide §1 |
| T2 | Position health tooltip (`leg-health-copy.ts`) | A position can be liquidated when your account falls below its total margin, or when this position falls below three fifths of its own. | IN PR 4127 | trader-guide §5 |
| T3 | Deposit above wallet balance (`shared.tsx`) | You only have {bal} in your wallet. | IN PR 4127 | trader-guide §1 |
| T4 | Stale market banner (`market-stale.ts`) | No live price: this market's price feed is not running right now (last update {age} ago), so new positions are refused. You can still close an existing position. It trades again by itself when a price lands. | IN PR 4127 | troubleshooting, trader-guide §7 |
| T5 | Halted feed banner (`quote.ts`) | This market's price feed is halted, so new positions and size increases are off. Reducing or closing your position still works. | IN PR 4127 | trader-guide §7 |
| T6 | Rate limit (`friendly-error.ts`) | The network is busy. Wait a moment and try again. If you had just sent something, check the page first. | IN PR 4127 | troubleshooting |
| T7 | Confirmation timeout (`friendly-error.ts`) | Not confirmed yet: it may still land. Check the page before you try again. | IN PR 4127 | troubleshooting |
| T8 | Refusal 1036 (`lp-withdraw.ts`) | This liquidity is held back while anyone has an open position on this market, however small. There is no time limit: it frees when they have closed. | IN PR 4127 | lp-guide §2 |
| T9 | Refusal 1029 (`lp-withdraw.ts`) | The market has to keep part of its liquidity as cover for the positions it has open, so that much cannot leave. Try a smaller amount, or wait until positions close. | IN PR 4127 | lp-guide §2 |
| T10 | Refusal 1023 at setup (`rc.ts`) | the risk controller's settings were refused: the spread must be at least twice the market's trading fee, and the spread plus the utilisation fee must stay below the gap between the market's initial and maintenance margin (1023) | IN PR 4127 | creator-guide §2 |
| T11 | Wallet decline (`lp-withdraw.ts`) | Your wallet did not approve it. Nothing was withdrawn. | IN PR 4127 | troubleshooting |

## Buffers, position NFTs, and feedback

| ID | Where | String | Status | Matches |
|---|---|---|---|---|
| B1 | Buffer summary (`BufferTranchePanel.tsx`) | Losses use the creator's share first, then yours. You can lose money. | IN PR 4127 | lp-guide §3 |
| B2 | Buffer exit note (`BufferTranchePanel.tsx`) | To withdraw: request, wait about {delay}, then finish within {window}. Losses still count while you wait. | IN PR 4127 | lp-guide §3 |
| N1 | Position NFT summary (`PositionNftPanel.tsx`) | Whoever holds the NFT owns the account and what is in it. Trades are made outside this page. Selling is not available here. | IN PR 4127 | risk-disclosures #34 |
| F1 | Try page feedback (`LeanTry.tsx`) | Tell us what broke | IN PR 4127 | README, try-in-5-minutes |

## Notes for the app owner

1. Previous copy gaps from 21 Dec (BufferTranche deposit wording, old Stake copy, "wait for the next update" on oversized orders, missing plain text for 1029/1036/1023, typed-size reset after declined wallet, and 3-step Enable trading text) are resolved in PR 4127.
2. One remaining copy opportunity (C6 above): adding a one-line note on `/create` and `/earn/risk` about RELEA-006 (pools can fill new positions while the mark catches up on devnet BTC, ETH, and SOL) would match `risk-known-limits.md` item 2.
3. Update `review-status.ts` when council passes land on the rewritten programs, and remove any stale fallback wording once the 27 Dec switch is final.
