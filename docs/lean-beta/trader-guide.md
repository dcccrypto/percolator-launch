# Trader guide (Lean beta)

**Devnet only, test money only.** The Lean beta runs on Solana devnet with test funds that have no real value. Nothing here is deployed on mainnet. Read [risk-disclosures.md](risk-disclosures.md) before you trade. For the 27 Dec 2026 launch, trading is open on BTC, ETH, and SOL markets only.

A perpetual future is a contract on a price with no expiry date. You deposit test USDC, open a long or short, and gain or lose as the mark price moves.

Terms used on this page:
* **Mark price:** the price the market uses for profit, loss, and liquidation. It follows a Pyth price feed in capped steps per update.
* **Notional:** size multiplied by mark price.
* **Initial margin (IM):** the collateral needed to open a position.
* **Maintenance margin (MM):** the collateral needed to keep a position open.
* **Atom:** the smallest unit of USDC (1 USDC equals 1,000,000 atoms).

## 1. Account, deposits, and unpaid gains

1. Connect a wallet on Solana devnet.
2. Claim test USDC and devnet SOL on `/faucet` if you need test funds (see [try-in-5-minutes.md](try-in-5-minutes.md)).
3. Deposit USDC in the **Trading account** panel. Tokens sit in the DEX vault controlled by Core; tokens leave the vault only when the account owner signs for them.
4. One trading account holds at most 8 market positions at once. Your free collateral is shared across your positions (cross-margin), while locked maintenance margin stays with its own market.

**Unpaid gains count 0 until paid.** On the rewritten Core (`percolator-lean` PR 73), a gain is paid into your account at once only if the market is active and its realized pool (plus any lendable insurance; launcher markets set insurance fronting to 0) covers all gains owed on that market. Otherwise the gain stays booked as unpaid. Until it is paid, it does not count towards opening a new position and cannot be withdrawn. Once losing positions are refreshed (anyone can refresh them), the market pays out booked gains.

## 2. Opening, closing, and withdrawing

* **Open.** Pick **Long** or **Short** on a live market and enter a size (in asset units or USD). Every opening order carries a price limit set by the app: the expected fill price (or a stressed quote computed at 90% of LP equity) plus 1% (100 bps) against you. If the fill would pass that limit, the program refuses the order with error 1027 and nothing changes.
* **Close.** Press **Close** on the order ticket or in the **Positions** tab. Pure closing orders are sent as reduce-only without a price limit. If the position vanished before landing, the program refuses with error 1023 instead of opening a new position. If the pool cannot take your whole close in one step (errors 107 or 108), the app tries closing in smaller pieces after simulating each piece first.
* **Withdraw.** Take out free collateral any time your remaining settled equity still covers initial margin and no position is bankrupt.
* **Other markets.** Trading through RiskController works while you hold positions in at most the program's other-market limit; if a position on another market is stale or closed (error 122), refresh or settle that position first.

### Closing on a RiskController market

The pool can still refuse a close if it lacks capital to take your position (errors 107 or 108) or if the oracle is stale (error 106). On a reducing order hit by error 106, the app sends one price update and retries once. If a close cannot land against the pool, you can wait, close against another trader, or use wind-down once the price is stale.

### Common refusals

| Code | What it means | What to do |
|---|---|---|
| 101 | Market is not active (winding down or resolved). | Close or claim instead of opening. |
| 106 | Oracle price is older than allowed. | Wait for a fresh price update; closes retry once with a crank. |
| 107 | Not enough margin on one side of the trade (yours or the pool's). | Use a smaller size or add collateral; on a close, retry in parts or wait. |
| 108 | Not enough free funds for the fee, spread, or withdrawal. | Deposit more or withdraw less. |
| 114 | Order would push open interest past the market's cap. | Use a smaller size. |
| 122 | A position on another market could not be refreshed. | Close or settle that other position first. |
| 1023 | Reduce-only order would not reduce your position. | Reload and check your open size. |
| 1024 | Market has no room left on this side right now. | Use a smaller size or wait for open interest to drop. |
| 1025 | Order exceeds the market's current leverage limit. | Use a smaller size or add collateral. |
| 1026 | Market is inside its launch age gate. | Wait a moment and try again. |
| 1027 | Fill price moved past your 1% limit. | Retry at the new quote. |
| 1031 | LP has no room for this size or hand-off. | Use a smaller size. |

## 3. Leverage and margin

* Initial margin, maintenance margin, liquidation fee, trading fee, and max price move are set at market creation and never change.
* Default launcher terms are 10% initial margin (10x market max) and 5% maintenance margin.
* On RiskController markets, usable leverage starts at 2x (for a 10% IM market) and steps up through depth tiers (5,000, 20,000, and 100,000 USDC of backing; up to 3x, 6x, and 10x) as liquidity grows. The ceiling drops at once under stress and rises by at most 1x per epoch. Initial margin also rises above the utilization kink (50% by default).

## 4. Fees and spread

* **Trading fee.** Charged on opening or taking over contracts; plain closes have no trade fee. Default launcher fee is 0.1% (10 bps). It goes to the market's reward account, not to the LP.
* **Spread.** Buys fill above the mark and sells fill below it. RiskController enforces spread at least twice the trading fee (default 0.2% or 20 bps on a 10 bps fee), plus a busy-market utilization fee (up to 2% or 200 bps, kept strictly below initial margin minus maintenance margin). A covered close fills at the mark.
* **Check the ticket.** Compare **Est. fill / limit** and **Fee / spread** before approving.

## 5. Liquidation and bankruptcy

A position can be taken over (liquidated) in two cases:
1. Your account's paid equity (plus eligible unpaid gains in active markets with a young price) falls below total maintenance margin across all positions.
2. Even while an unpaid gain in another market covers total maintenance margin, a single position can still be taken over if your free collateral plus that position's lock and own unpaid gain fall below three fifths (60%) of its own maintenance margin.

Other rules to know:
* Locked maintenance margin on your other markets is never taken to pay a loss on this market. Free collateral is shared, and older markets are paid from free collateral first, so a bad market can drain your free collateral and push another position into liquidation.
* Anyone can trigger a refresh or takeover when the state allows it.
* If a losing position cannot pay from its unpaid gain, free collateral, and locked maintenance margin, the market's buffer pays next. If the buffer runs out, the market enters wind-down or cuts opposite-side positions.

## 6. Funding

Funding moves money between longs and shorts so the perp stays near its index. Positive means longs pay shorts; negative means shorts pay longs.

* Launcher markets default to a funding cap of 5 bps per 8 hours (`FUNDING_CFG`), and the launcher caps markets at 100 bps (1%) per 8 hours (Core's hard ceiling is 1,000 bps or 10% per 8 hours).
* Funding follows the premium of fee-paying fills over the mark. Recent fixes (`percolator-lean` PR 64 and PR 66) make `oracle_adapter` charge the premium rate per elapsed slot instead of flipping on crank timing, and make FeedRelay count funding in Core's units (`1/10,000` of a price unit) so frequent cranks do not drop small charges.
* Whoever holds a position at the crank pays or receives for the full gap since the last update (plus any carried funding on FeedRelay).
* A large price jump that uses the whole per-update step leaves no room for funding in that update.
* If the price stops updating, the mark and funding freeze. Check the stale-price notice before relying on a displayed rate.

## 7. Lagging mark, stale prices, and wind-down

* **Lagging mark.** The mark moves by at most `maxMoveBps` per update (default 6 bps, or 0.06%; half that on back-to-back slots). After a sudden move, the mark catches up over several cranks. On devnet (test money, BTC, ETH, and SOL only; decision RELEA-006), opens are still allowed while the mark catches up.
* **Stale price.** If no fresh update lands within `maxStaleness` (default 1,500 slots, about 10 minutes), new positions are refused and anyone can start a wind-down.
* **Protocol halt.** Only the protocol owner can halt a FeedRelay; creators cannot. While halted, the app blocks opens and size increases, while closes still work.
* **Wind-down.** Once a market winds down, no new positions open. Anyone can clear open positions at the last mark and resolve the market; unpaid winners share the market's remaining pool pro-rata.
