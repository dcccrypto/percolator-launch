# Market creator guide (Lean beta)

**Devnet only, test money only.** Nothing here runs on mainnet. On the 27 Dec 2026 devnet launch, creators can launch perpetual markets on **BTC, ETH, and SOL** Pyth push feeds only. User tokens on PushFeed are not open yet. Read [risk-disclosures.md](risk-disclosures.md) first.

## 1. Launch and open a market in one press

On the new programs (`percolator-launch` PR 4127), creating a market, setting its price feed, initializing its risk controller, and depositing initial liquidity run in one flow on `/create`:

* **2 wallet approvals** if your wallet supports signing multiple transactions together (`signAllTransactions`), or **3 approvals** if it signs one transaction at a time.
  * Approval 1: creates the launch record and the Core market (`LaunchMarket`).
  * Approval 2 (or 2 and 3): creates the FeedRelay, buffer pool, first price update, and `Activate`, followed by `InitRisk` plus your initial liquidity deposit in one atomic transaction.
* **No double first deposit.** Your initial liquidity travels inside the same transaction as `InitRisk`, whose address comes from your market and creator wallet. The chain refuses a second one, so double presses, second tabs, or strangers cannot make you deposit twice.
* **No settlement accounts.** Settlement accounts were removed with the old programs. You only deposit your liquidity (default 1,000 USDC, minimum 1 USDC) plus about 0.015 SOL for rent and transaction fees (0.009 SOL measured).
* **Automatic keeper pickup.** The keeper discovers newly launched markets from their launch records; no extra registration step is needed.
* **Interrupted launch.** If you close the tab or step 2 fails, return to `/create` (or `/my-markets`) with the same wallet and press **Finish launch** (or **Finish opening**). The app reads what already landed from chain state.

## 2. Market defaults and limits

| Setting | Default on `/create` | Program rule |
|---|---|---|
| Price feed | Freshest BTC, ETH, or SOL Pyth push feed | Feed must be registered and updated within 60 seconds; feeds stale for 600 seconds or more are disabled in the form |
| Initial margin (IM) | 10% (1,000 bps) | Fixed at creation, never changes; must be above MM and up to 100% |
| Maintenance margin (MM) | 5% (500 bps) | Fixed at creation; must hold 5 price updates at max move plus liquidation fee |
| Liquidation fee | 0.5% (50 bps) | Fixed at creation; cannot exceed MM |
| Trading fee | 0.1% (10 bps) | Fixed at creation; at least launcher floor (refused 906 below) and at most 10% (1,000 bps) |
| Max price move per update | 0.06% (6 bps) | Fixed at creation; must be an even integer between 2 and 100 bps |
| Price max age (`maxStaleness`) | 1,500 slots (about 10 minutes) | Launcher allows 300 to 1,500 slots (at least 316 slots for oracle class 0, error 1095) |
| Funding cap | 5 bps per 8 hours | Fixed at creation (`FUNDING_CFG`); launcher max is 100 bps per 8 hours |
| Initial liquidity | 1,000 USDC | Minimum 1 USDC; checked against wallet balance before first approval |
| Spread and utilization | 0.2% (20 bps) spread, up to 2% (200 bps) util | Must satisfy `2 * trade fee <= spread` and `spread + util < IM - MM` (error 1023) |
| Leverage tiers | Start 2x, tiers 3x, 6x, 10x at 5,000 / 20,000 / 100,000 USDC | Cannot exceed `1 / IM` |

**Stale feed retry at launch.** If the Pyth feed has not updated in the last 60 seconds, step 2 is refused with error 300 and nothing changes. The app automatically retries every 5 seconds for up to 3 minutes with a **Cancel** button.

**Permits (`BetaGate`).** When the launcher config pins a BetaGate, creators need a permit and launches must stay inside gate caps (markets per creator, open interest cap, minimum IM, max move, max staleness, max trade fee). Exact deployed caps are read from chain at runtime.

## 3. Your liquidity and the open-position lock

Your initial deposit becomes the market's LP balance. It earns the spread and loses when traders profit.

* **Locked while positions are open.** In RiskController v9, you cannot withdraw liquidity or lower the stress pad (20% to 50%) while any holder record is open on an active market (error 1036). Even 1 open unit (0.000001 contract) locks 100% of LP principal with no time limit.
* **Lagging-mark exposure (RELEA-006).** On devnet with test money (BTC, ETH, and SOL only), pools can fill new positions while the mark is catching up to Pyth. See [lp-guide.md](lp-guide.md) and [risk-disclosures.md](risk-disclosures.md) for measured numbers.
* **Manage on `/my-markets`.** View active, ended, or closed markets you created, refill an emptied market, or withdraw unlocked liquidity.

## 4. Fees and what `Distribute` pays

Every opening trade pays the trading fee into Core's `rewardAccrued` for your market (owned by the launcher split PDA, not directly to your wallet). Anyone can call `Distribute` (permissionless) to split `rewardAccrued` into 3 shares:

1. **Protocol share** to the protocol owner.
2. **Buffer share** to the market's loss buffer (falls back to the protocol owner if the market is neither ACTIVE nor WINDDOWN).
3. **Creator share** (the remainder after floor division) to your wallet.

There is no Earn vault share and no LP vault share (`BindVault` was removed). In a RESOLVED market with no unpaid gains left, remaining pool dust and any leftover insurance also move into `rewardAccrued` and split through `Distribute`. Liquidation fees go to the liquidator, not to `rewardAccrued`. Exact devnet split percentages are shown in the pre-flight summary on `/create` before you sign.

## 5. Price relay, staleness, and halts

* FeedRelay accepts Pyth push updates younger than 60 seconds and within confidence limits.
* If the market's price ages past `maxStaleness` (default 1,500 slots, about 10 minutes), opens stop and anyone can start a wind-down.
* **You cannot halt your market.** For launcher markets, the FeedRelay guardian is the launcher's protocol owner, not the creator. Only the protocol owner can halt the relay or register and retire feeds.
* **Verified status.** `Activate` sets a market verified after checking its oracle, mark, identity, and buffer pool. Anyone can call `Unverify` or `UnverifyMark` if those checks stop holding.

## 6. What you can and cannot do

* **You can:** launch and open a BTC, ETH, or SOL market; set dials inside program rules; add liquidity when empty; withdraw liquidity when no holder record is open; collect your creator fee share via `Distribute`; seed your market's BufferTranche first-loss junior share on `/earn`.
* **You cannot:** change margins, fees, speed limit, oracle authority, or fee recipient after creation; pause, halt, or unwind the market; withdraw traders' collateral; withdraw LP principal or lower stress pad while any position is open on an active market.
