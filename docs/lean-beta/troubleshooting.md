# Troubleshooting (Lean beta)

**Devnet only, test money only.** Nothing here uses real funds. If something fails, check the network state on the page before retrying.

## Declined wallet prompt

* **What happened.** You rejected or closed the wallet approval window.
* **What changed.** Nothing was sent and nothing was withdrawn.
* **What to do.** Your typed order size or withdrawal amount stays in the box until the action succeeds, so press the button again when you are ready. The app does not reopen the wallet on its own after a decline.
* **If a wallet popup did not appear.** Check your wallet extension for an already open approval window, or unlock the wallet and try once more.

## Stale price or paused market

* **On a trade page (`No live price` or error 106).** The market's price is older than its allowed max age (default 1,500 slots, about 10 minutes). New positions are refused until a fresh price lands.
  * **To close an open position:** press **Close**. When a reducing order hits error 106, the app sends one price update and retries the close once. If the feed stays dead, anyone can start a wind-down and settle positions at the last mark.
  * **If the price feed was halted by the protocol:** opening and growing positions are off, while reducing and closing still work.
* **When creating a market (error 300, feed stale).** FeedRelay requires a Pyth price updated within the last 60 seconds. If the feed is quieter than that, the launch step fails with nothing changed, and the app retries every 5 seconds for up to 3 minutes with a **Cancel** button. Wait for the retry or press **Finish launch** again in a minute.
* **Disabled token on `/create`.** Feeds stale for 600 seconds (10 minutes) or longer on devnet are disabled because a market on them could not trade. Pick a fresher feed.

## Stuck or interrupted market launch

* **Stopped part way.** A launch creates the market in step 1, then sets the price feed, risk controller, and first liquidity. If you close the tab, lose connection, or decline step 2, nothing is lost.
* **How to finish.** Open `/create` (or `/my-markets`) with the same wallet. Press **Finish launch** (if the price step has not landed) or **Finish opening** (if the market has its price and needs its risk controller and liquidity). The app reads what already landed from chain state, so any device with the creator wallet can finish it.
* **Can I pay liquidity twice?** No. The first liquidity deposit travels in the same transaction as the risk controller, whose address is derived from the market and creator. The chain refuses a second one, so double presses or second tabs cannot charge the first deposit twice.
* **Unsettled step 1.** If the page says it is not known yet whether your last launch reached the network, wait a minute and press **Finish launch**.
* **Closed before opening.** If step 1 sat with no price for about 10 minutes, anyone can close it. None of your USDC went in; launch a new market.
* **Address already in use.** If an address holds lamports from outside, press **Launch market** again to start over with fresh addresses.
* **Not enough SOL or USDC.** Launching checks balances before the first prompt. You need about 0.015 SOL for rent and fees plus your chosen liquidity amount (default 1,000 USDC, minimum 1 USDC). Claim test funds on `/faucet` or get devnet SOL at [faucet.solana.com](https://faucet.solana.com).

## Rate limit or busy network (HTTP 429)

* **While sending a signed transaction.** On HTTP 429, the app automatically re-sends the exact same signed transaction bytes at 1, 3, 7, and 12 seconds elapsed (waits of 1, 2, 4, and 5 seconds, within 15 seconds total). Because it re-sends the same signed bytes, the transaction can land at most once and does not ask your wallet to sign again.
* **When retries run out or confirmation times out.** The app stops with `"The network is busy. Wait a moment and try again. If you had just sent something, check the page first."` or `"Not confirmed yet: it may still land. Check the page before you try again."` (after 90 seconds of polling). The app never opens the wallet again on its own after a re-send or unclear answer. Wait a few seconds, check your balance or position on the page, and only press again if the action did not land.
* **Refilling an emptied market's liquidity.** After signing a refill deposit on `/my-markets`, the page holds back another refill for 150 seconds (about 3 minutes) if the first one did not confirm, so a refill cannot land twice.
* **Faucet rate limits.** The devnet faucet allows 1 claim per wallet per 24 hours, refuses wallets that already hold half a grant or more, limits claims per network address (default 5 per 24 hours), and caps total grants across all users (default 60 per hour). If it says `"busy"`, try again later.

## Feedback

If an error keeps happening or a message is unclear, report it on `/try` under **Tell us what broke** (8 to 1,500 characters, up to 5 messages per address per hour). Include what page you were on, what you pressed, and the exact error line. Public questions can go to `@PercolatorTrade` on X.
