# Trader guide (Lean beta)

> **Status.** The Lean beta runs on a test network (devnet). Nothing here is deployed on mainnet. Read [risk-disclosures.md](risk-disclosures.md) before you trade. Rules marked **(option B)** belong to the RiskController build in percolator-lean PR #31, which is not merged yet; devnet still runs the earlier build (v8c). See [README.md](README.md#status-of-option-b).

A perpetual future ("perp") is a bet on a price with no expiry date. You post collateral (USDC), pick a side, and win or lose as the price moves. You can close whenever the market lets you.

Terms used below:
- **Mark price**: the price the market uses for profit, loss and liquidation. It comes from a price feed, not from the last trade.
- **Notional**: size × mark price. A 0.02 BTC position at $46,070.88 has a notional of $921.42.
- **Initial margin (IM)**: the collateral a position needs to be opened.
- **Maintenance margin (MM)**: the collateral a position needs to stay open. Below it, the position can be liquidated.
- **Atom**: the smallest unit of USDC (1 USDC = 1,000,000 atoms).

## 1. Get started

1. Connect a wallet on the Lean page. The badge next to the title says whether you are on test funds or real funds.
2. Deposit USDC. It sits in one token vault that no key controls, and an idle deposit is never short-changed by what other users do ([engine README, promise 1](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#1-your-money-is-where-the-exchange-says-it-is)).
3. On devnet only: the app can show a **Get test USDC** button. It is off unless the operator has set it up, so it may be missing.

Once you hold positions, your balance moves with price, funding, fees, liquidation and ADL. Your deposit is shared by all your positions in an account (cross-margin); an account holds at most 8 market positions. One market's loss can use collateral that backs another market, up to the rules in section 5.

## 2. Open and close

- Pick a market, choose **Buy** (long: you gain when the price rises) or **Sell** (short: you gain when it falls), and type a size. Markets with trading switched on show an expected fill price before you send.
- An order that opens gets a price limit set by the app: the expected price shown (or a slightly worse one when the market is near its busy point) plus 1% against you. A close that only reduces your position is sent without a limit. If a fill would be worse than the limit, the program refuses the order and nothing changes (error 1027). The program also refuses fills too far from the mark (130).
- To close, send the opposite order for your position size on the same market. A position on another market shows "Close it on its market card"; close it there.
- You can **withdraw** collateral at any time as long as, after the withdrawal, your account still meets initial margin and none of your positions is bankrupt. One transaction signed by you is enough, and a stalled price feed on one market does not block it. This assumes your transaction gets into a block ([engine README, promise 11](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#11-withdrawing)).

### Closing on a market with a risk controller: what is and is not promised

The spec's promise is: "While the pool is inside its risk window and your own position is solvent, you can close your whole position with no deposit from anyone." Three limits come with it.
- **The risk window is not a state you can see.** It is a precise set of conditions on the price path, funding and *other holders' exits*. At one moment a small holder can be inside it and a large one outside. The promise itself gives no numbers; measured edges are in [risk-disclosures item 43](risk-disclosures.md). It also needs the LP not to have withdrawn capital since the pool's last lock check: on the build devnet runs today an LP can withdraw while you hold a position, which can take the pool outside its window. Option B (not deployed yet) blocks that.
- **Outside the window a close can be refused (107)** because the pool lacks the capital to take your position, even though your own margin is fine. Adding collateral does not fix that. You may have to wait, trade peer to peer, or use wind-down.
- **A one-atom difference.** If your position and the pool's opposite position differ by exactly one atom, the close may first need a top-up from your own wallet. Its size is set on chain and no bound on it is proved.

### What the app can refuse, and what it means

| Message or code | What it means | What to do |
|---|---|---|
| "this order is too large: max about X right now" | The market has room for less than you asked. Waiting will not help. | Send a smaller size. |
| "no room on this side right now" (RC 1024) | The liquidity provider's capacity on your side is used up. | Try again after open interest drops, or take the other side. |
| "above the market's current leverage limit" (RC 1025) | You do not have enough collateral for this size at today's margin. | Make it smaller or add collateral. |
| "margin: close a little less or add collateral" (107) | After the trade your collateral would be below initial margin. On a market with a risk controller, a close can also be refused 107 because the pool lacks the capital to take your position (outside the risk window); adding collateral does not fix that. | Reduce the size or deposit more; if it is a close, wait, trade peer to peer, or use wind-down. |
| "oracle price too old" (106) | The price feed is older than the market's allowed age. Opens and hand-offs wait. A reduction that nets against an opposite-side position still works; a close that needs the liquidity provider to take over your position is refused while the price is stale. | Retry after the next price update, or use wind-down if it stays stale. |
| 108 | The trade fee or spread cannot be paid from your capital, or (on a close handed to the pool) the pool's free capital cannot cover its fee. | Deposit more; if it is a close, see the note above. |
| 114 | The fill would push open interest above the market's cap. | Smaller size. |
| 115 | Opens are refused while the market is in deficit after an unpaid bankruptcy (anyone can start a wind-down), or on a side that ADL has fully wiped. | Wait, or close. |
| 101 | Opens need an ACTIVE market. A market in wind-down accepts only reductions. | Close instead. |
| 130 / 1027 | The fill was too far from the mark or past your limit. | Retry. |

Sources: refusal codes in [Program.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/Percolator/Program.lean) and [RiskController.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/Companions/RiskController.lean); texts in `app/lib/engine/addons/views/rc.ts` and `quote.ts`. For some codes (for example 114, 116, 117, 130, and the LP-lock codes 1029, 1035, 1036, 1037) the app has no plain-language text yet and shows "refused: name (code)".

## 3. Leverage and margin

- Leverage is limited by the margin rules. At 10% initial margin the top leverage is 10×; at 5% it is 20× (1 ÷ IM).
- Margin for a position is a percentage of its notional, with a small fixed floor. Initial margin and maintenance margin are set when the market is created and never change. Maintenance is always below initial.
- On a market with a RiskController, the leverage you can actually use today is lower than the top setting while the liquidity provider's cushion is thin. It is the smaller of a stored ceiling and a target based on how much liquidity backs the market. The ceiling drops at once and rises by at most 1× per epoch. Initial margin also rises as the market fills up.
- **Example (default creator settings).** A creator sets initial margin 10% and keeps the default liquidity of 1,000 USDC. The book is below the first depth tier, so the market starts at 2× leverage, not 10×. A $100 position then needs about $50 of collateral. If the creator adds more liquidity and the market reaches higher tiers, the allowed leverage steps up toward 3×, 6× and 10×.

## 4. Fees and the price you get

Three costs apply when you trade.

1. **Trade fee.** A fixed percentage of notional, set when the market was created and never changed. A new launcher market defaults to 0.1% (10 bps). Opening charges the fee; a plain close has no fee line. The fee goes to the market's reward account, not to the liquidity provider.
2. **Spread.** The fill is not at the mark. A buy fills a little above it and a sell a little below. On a market with a RiskController the spread has a fixed part and, when the market is busy, a utilisation part that grows once usage passes a kink. The program also refuses fills too far from the mark (130) or past your limit (1027). A reducing trade that the liquidity provider covers fills at the mark exactly.
3. **Funding** (section 6).

**Check the price before you send.** The ticket shows an expected price. The spread is not always itemised on the page, so compare it with the mark.

**Worked example (a measured devnet round trip; fee and spread reconstructed from the formulas).**
- You deposit 2,000 USDC and open a 0.02 BTC long. The mark is $46,070.88, so notional at the mark is $921.42.
- The trade fee at 10 bps is $0.92.
- The long filled at $46,941.62, which is $870.74 above the mark. On 0.02 BTC that costs 0.02 × 870.74 = $17.41 of spread.
- You close with the price unchanged, then withdraw everything: 2,000 − 18.34 (0.92 fee + 17.41 spread; 18.336 before rounding) = about **1,981.66 USDC**.
- That is about 2.0% of notional (the entry premium alone was 1.89%), far more than the 0.1% fee shown. The extra is the spread on a fresh market with a small liquidity pool. Which part of the spread (fixed, utilisation or matcher) produced it, and the market's max-move setting in that run, were not recorded. Treat the figure as an illustration of what a thin market can cost, not as a typical fee.
- Source: devnet walk of 21 Dec 2026 (hosted-devnet UX findings F9); the fee and spread split reconstructed against the spread code at [Program.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/Percolator/Program.lean#L1282-L1305).

**The risk controller's fee rule (option B).** A market's spread must be at least twice its trade fee (`2 × fee ≤ spread`). It is checked when trading is enabled and when the dials change, and the shipped setting (fee 10 bps, spread 20 bps) meets it exactly. This protects liquidity providers from a creator who could otherwise route fees to themselves ([risk spec](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L140-L147)).

## 5. Liquidation

- A position can be liquidated when your account's equity on it falls below that position's maintenance margin. Equity here is your free collateral, plus the margin locked for that position, plus its unsettled profit or loss.
- **Example.** You hold a $10,000 long at 10% IM and 5% MM. It needs $1,000 to open and $500 to stay open. If equity on the position falls below $500, a liquidator may take it over.
- **Fee.** The liquidator's fee is at most the market's liquidation fee times the notional, for example 0.5% × $10,000 = $50. It is never less than a quarter of that ($12.50) unless your account cannot pay it, and it is capped by your free collateral plus that position's locked margin. It is paid from free collateral first, then that position's locked margin.
- **Your other positions are not touched.** Locked margin on your other markets cannot be used to pay this loss or fee. But anything above maintenance backs all your positions, so a loss on one market can leave another with no cushion. To cap a bet on a market you do not trust, use a separate account for it.
- **Bankruptcy.** If a position loses more than your collateral on it can cover, the loss is taken in this order: that position's own unpaid profit; your shared free collateral; that position's locked maintenance margin. If you still cannot pay, the position is closed by ADL (auto-deleveraging): opposite-side positions on the same market are scaled down pro-rata at the mark. Insurance fronting for winners pauses in a deficit, ADL or wind-down. Unpaid winners all take the same percentage cut.

Sources: [Program.lean liquidation](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/Percolator/Program.lean#L1775-L1830), [README waterfall](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#how-a-bankruptcy-is-handled-the-waterfall).

## 6. Funding

Funding is a periodic payment between longs and shorts that pulls the perp price toward the index. When the rate is positive, longs pay shorts; when negative, shorts pay longs.

- The rate is a percentage of the mark per 8 hours, with a cap fixed when the market is created. A launcher market's cap is at most 1% per 8 hours.
- On a market with a price relay, funding is sent with the price update by the relay (a keeper "cranks" it). It is sent only when the averaged premium is above the market's deadband (1 bp in the app's default) or a carried amount is owed, and only when the market is not empty. The premium comes from recent fills: how far fills were from the mark, weighted by size, fading to zero over a set number of slots.
- Funding and each price step share one per-update budget, so a large price step leaves less room for funding in that update.
- **Example.** A market caps funding at 1% per 8 hours, and the mark is $46,000. At the cap, a long pays at most about $460 per BTC every 8 hours (1% × $46,000). A position of 0.02 BTC pays at most about $9.20 per 8 hours. A real rate is usually well below the cap.
- **If the keeper stops,** the mark and funding freeze. The page may still show the last funding rate as if live. Check "price last updated" before you rely on it.

## 7. Price feed, staleness and wind-down

- The mark moves at most a fixed share of the price per update (the "speed limit"), and half that on back-to-back slots. This limits how fast anyone running the feed can move your mark. It does not make the feed honest: if a creator controls a market's feed, they can move the price at that speed.
- A market has a staleness limit. If the feed is older than that:
  - opens, liquidations and hand-offs are refused. A reduction that nets against an opposite-side position still works; a close that needs the liquidity provider to take over your position does not, and wind-down is then the way out;
  - **anyone** can start a wind-down. Anyone can also start one when the market is in deficit after an unpaid bankruptcy. On launcher markets the protocol owner can halt the price relay, which ages the price and leads to the same wind-down; creators cannot.
- **Wind-down.** There is no waiting period: Core (a653dcf) does not use the exit-window field, so as soon as the market is wound down anyone can close open positions one at a time at the last mark, then resolve the market once nothing is open; winners are paid pro-rata from the market's pot. Your close in a wind-down appears in your history as "closed by wind-down". You then withdraw as normal.
- **If a market is not cranked** within its staleness limit on devnet, a stranger can wind it down and your position is closed against it.
- On devnet the sponsored BTC feed posts roughly every one to two minutes and each post is already 55 to 83 seconds old when it lands, so the mark moves in steps. Only BTC was fresh in testing; markets on feeds that are hours or days stale cannot trade.

## 8. What the engine does and does not promise

Promised (proofs cover all sequences of transactions unless the README says "one instruction" or "one transaction"):
- Nobody can withdraw or trade from your account without your signature, except the six things the README lists, plus a market-maker program you opted into.
- Fees, margins, the speed limit and the oracle key cannot be changed after a market is created.
- You are liquidated only below maintenance margin, with a capped fee (the trigger and fee cap are proven for the liquidation instruction, not yet for all sequences; other positions untouched is all-sequences).
- Winners are paid from their market's losers, and an unpaid winner never takes a bigger cut than another.

**Not promised** ([README](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/README.md#what-is-not-promised)): that the oracle is honest; that anything above maintenance margin is ring-fenced; that someone will take the other side of your close on a live market; transaction ordering; a good price from a market maker you opted into; that a market's fee recipient is fair (check it before trading).

The code is not audited for production use. Full list of limits: [risk-disclosures.md](risk-disclosures.md).
