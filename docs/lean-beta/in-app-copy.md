# In-app copy list (Lean beta)

Short strings for the Lean page's panels, tooltips and refusals, written to match the guides. **This lane did not edit app code**; the hosted-devnet lane owns it. Each line gives a suggested place, the string, and the guide section it matches. `{x}` is a value the app fills in. Strings marked **REPLACE** correct an existing app string; **NEW** fills a gap where the app shows only "refused: name (code)".

Wording rules: plain words, no unexplained terms, no number the docs do not back. Where a rule belongs to option B (percolator-lean PR #31), the string is marked **(option B)** and should show only on markets running that build.

## Global

| ID | Where | String | Matches |
|---|---|---|---|
| G1 | Cluster badge (test) | Test funds only. Nothing here is on mainnet. | README |
| G2 | Page footer | Beta software, not audited for production use. You can lose everything you put in. | risk-disclosures |
| G3 | Review line, text-only acceptance (existing: "reviewed, not a plain pass, accepted for the beta") | Reviewed by us, not by an outside auditor. Accepted for the beta, not a formal pass. | risk-disclosures 1-8 |
| G4 | Add-on not offered (existing, keep) | Its security review has not been accepted, so this app does not offer it. | lp-guide §6 |

## Trader

| ID | Where | String | Matches |
|---|---|---|---|
| T1 | Order size tooltip | The most you can order is limited by this market's room on your side and by your collateral. | trader §2 |
| T2 | Expected price tooltip | The fill is a little above the mark when you buy and a little below when you sell. That spread pays the liquidity provider. It is separate from the fee. | trader §4 |
| T3 | Cost line under the ticket (NEW) | Fee {fee}% + spread about {spread}%. Check the price before you send. | trader §4 |
| T4 | Fee tooltip | A fixed share of the trade, set when the market was created. It goes to the market's fee account, not to the liquidity provider. | trader §4 |
| T5 | Leverage tooltip | The most you can use today depends on how much liquidity backs this market. It can be lower than the top setting, and it can change. | trader §3 |
| T6 | Funding tooltip | Longs and shorts pay each other this rate every 8 hours so the price stays near the index. Positive: longs pay shorts. | trader §6 |
| T7 | Funding frozen (NEW, when the price is stale) | The price has not updated for {age}. Funding and the mark are not moving. Do not rely on this rate. | trader §6, §7 |
| T8 | Liquidation tooltip | If your equity on a position falls below its maintenance margin ({mm}), it can be liquidated. Your other markets' locked margin is not touched. | trader §5 |
| T9 | Liquidation fee tooltip | At most {liqFee}% of the position. Paid from your free collateral first, then that position's locked margin. | trader §5 |
| T10 | Stale-price banner (opens) | The price is older than this market allows. Opening is paused. Some closes still work; if yours is refused, wind-down is the way out. | trader §7 |
| T11 | Wind-down banner | This market is winding down. You cannot open. Anyone can close positions one by one now; there is no waiting period. | trader §7 |
| T12 | Withdraw tooltip | You can take out any amount that leaves your account above initial margin, if none of your positions is bankrupt. | trader §2 |
| T13 | Refusal 107 (existing; add a second line when the order is a close) | margin: close a little less or add collateral. (Close: the pool may lack capital to take your position; wait, trade peer to peer, or use wind-down.) | trader §2 |
| T14 | Refusal 1024 (existing, keep) | the market has no room left on this side right now: try a smaller size | trader §2 |
| T15 | Refusal 114 (NEW) | This would take the market past its open-interest limit. Try a smaller size. | trader §2 |
| T16 | Refusal 130 (NEW) | The fill price was too far from the mark. Try again. | trader §2 |
| T17 | Refusal 108 (NEW) | Your balance cannot cover the fee and spread. Deposit more. (If you were closing, the pool may lack free capital for its fee: wait, trade peer to peer, or use wind-down.) | trader §2 |
| T18 | Ticket default-size hint (REPLACE "wait for the next update") | Too large for this market right now (max about {max}). Waiting will not change this: try a smaller size. | trader §2 |
| T19 | Wind-down close in history (existing, keep) | The market was wound down, so your position was closed by the wind-down. (Row label: closed by wind-down.) | trader §7 |

## Liquidity providers

| ID | Where | String | Matches |
|---|---|---|---|
| L1 | Liquidity card, locked **(option B)** | Locked while anyone holds an open position here. When all positions close, or the market winds down, this lock lifts; a stress limit still applies, so you may not get everything out. | lp-guide §2 |
| L2 | Refusal 1036 (NEW) **(option B)** | Your liquidity is locked while any position is open, even a tiny one. It unlocks when they all close. | lp-guide §2 |
| L3 | Refusal 1029 (NEW) | This would leave too little to cover a price move. Withdraw less. | lp-guide §2 |
| L4 | Refusal 1035 (NEW) | This order is more than the liquidity here can cover. Try a smaller size. (Creator view: add liquidity.) | trader §2, lp-guide §2 |
| L5 | Refusal 1037 (NEW), withdrawal | That money is held for traders' top-ups and cannot be withdrawn. | lp-guide §2 |
| L5b | Refusal 1037 (NEW), order | The market's settlement account cannot cover this order. Try later or smaller. | trader §2 |
| L6 | Add-liquidity warning | Liquidity can lose money when traders win. You earn the spread; the trade fee goes to the market's fee account. | lp-guide §2 |
| L7 | Dial change refused **(option B)** (NEW) | You cannot lower the stress size while positions are open. | lp-guide §2 |
| L8 | Spread input hint **(option B)** | Spread must be at least twice the trade fee. | creator §2 |
| L9 | Refusal 1023 at enable-trading **(option B)** (NEW) | Shown only when the form found spread below twice the fee; otherwise show the program's own error: The spread is too small for the trade fee. Make the spread at least twice the fee. | creator §2 |

## BufferTranche and stake

| ID | Where | String | Matches |
|---|---|---|---|
| B1 | Buffer deposit text (REPLACE "pays for losses that nobody else covers") | Your deposit joins this market's loss buffer. When Core charges a loss to the buffer, the creator's share is used first, then yours. That is the order only: you can still lose money, including to token-issuer actions. | lp-guide §3 |
| B2 | Exit help | Request an exit, wait {delay}, then complete it within {window} or start again. You stay exposed to charged losses while you wait. You get the lower of your current value and the value your shares had when the batch was set up. | lp-guide §3 |
| B3 | Other stakers note | Others may stake in the same pool and leave at any time. Their stake is not counted as protection for you. | lp-guide §3 |
| B4 | Creator junior lock | The creator's share stays in while stakers are in and a position is open. | lp-guide §3 |
| B5 | Stake text (existing v2.2 text, keep; hide the older copy) | Staked funds can be lost if a market's losses use up the creator's stake, bonds and Earn deposits. | lp-guide §5 |

## Earn vault

| ID | Where | String | Matches |
|---|---|---|---|
| E1 | Lower-risk label | Lower-risk shares lose value only after the higher-risk shares are used up. They can still lose. | lp-guide §4 |
| E2 | Higher-risk label | Higher-risk shares take losses first and get what is left. | lp-guide §4 |
| E3 | Withdrawal help (existing, keep) | Withdrawals are set aside when you ask, paid in batches, and can be collected about {delay} after a batch starts. | lp-guide §4 |
| E4 | Withdrawal amount | You get the lower of the live value and the value when the batch was set up. | lp-guide §4 |

## Market creator

| ID | Where | String | Matches |
|---|---|---|---|
| C1 | Fee split (existing, keep) | Every trading fee is split automatically: you {c}%, protocol {p}%, stakers {s}%, Earn vault {e}%. | creator §4 |
| C2 | Fee note (NEW) | Fees go to a launcher account first. Anyone can trigger the split; your share is paid to your wallet. | creator §4 |
| C3 | Price max age help | The price relay accepts a price only if its feed updated less than 60 seconds ago. If your price goes stale, anyone can wind your market down. | creator §5 |
| C4 | Price max age minimum | At least 316 slots (about 2 minutes) for the standard price adapter. | creator §1 |
| C5 | Halt note (NEW) | You cannot pause or halt this market. Only the protocol can halt the price relay. | creator §5 |
| C6 | Fixed-at-birth note | Margins, fees, speed limit and fee recipient cannot be changed after launch. | creator §1, §6 |
| C7 | Enable-trading help (existing, keep) | Enabling trading takes 3 wallet approvals: the risk controller, its settlement accounts, then your liquidity. | creator §2 |
| C8 | Liquidity lock note at enable **(option B)** | Your liquidity stays in while anyone holds a position. | creator §3 |
| C9 | Stale feed choice | Not fresh on this network: a market on it could not trade. | creator §1 |
| C10 | Permit note (existing, keep) | Market creation is limited to permitted creators in this beta. | creator §1 |

## Position NFT

| ID | Where | String | Matches |
|---|---|---|---|
| N1 | Panel intro (existing, keep) | A position NFT is a trading account you can sell. Whoever holds the NFT owns the account behind it and everything in it. | creator §7 |

## Notes for the app owner

- Existing strings that conflict with the docs: the BufferTranche deposit sentence (B1), the older stake copy that says stake "covers the market's losses first" (B5), and the ticket advice "wait for the next update" when a size is too large (T18).
- No plain text was found in the app source for refusals 1029, 1035, 1036, 1037, 114 and 130 (T15, T16, L2 to L5). 108 may have text in the SDK tables; check before using T17.
- The create form does not check spread ≥ 2 × fee before signing (L8, L9) and accepts a 300-slot staleness that the program refuses for adapter markets (C4).
- The "Open interest cap (USDC)" label may not be the unit the program stores (base units of the asset). The sources read here do not settle it.
- Order-ticket spread is not itemised today (T3).
