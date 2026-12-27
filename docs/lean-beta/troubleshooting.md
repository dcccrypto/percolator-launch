# Trouble shooting

Most refusals say what to do.

| What you see | What to do |
|---|---|
| The wallet does not connect, or balances look empty | Set your wallet to **devnet** |
| "Your wallet has no test USDC yet." | Open **More**, then **Get test money** |
| The faucet says no | A wallet that still holds half a grant cannot claim again. There are also daily and hourly limits |
| "The price passed your limit." / "Too slow." | Nothing happened. Press again |
| "This market's price is still catching up with the token's pools." | Opening waits. Closing still works |
| "This market's own price was last updated … ago." | Opening waits for the next price |
| "This market is full." | Try a smaller size |
| "Too much leverage for this market." | Deposit more, or a smaller size |
| "The price has just jumped, and the market's own price is still catching up." | Wait a few minutes and try again |
| "There is not enough margin for this order, on your side or the pool's." | Try **Close all**, or wait |
| "Fast trading is down." | Press **Close with your wallet**. Opening waits |
| "The answer got lost." | Look at your position before you press again |
| "This device may no longer trade." | Sign once with your wallet |
| **Withdraw** is greyed out or takes less than you want | With a position only the **Free** part can leave. Finish or cancel a close you asked for |
| "The market still owes you a gain." | Withdraw again later. It stays yours |
| A market says **Closes only** | Nothing new can be opened there. Close and withdraw as usual |
| "Several of your orders failed on their own terms." | You can open new positions again tomorrow. Closing still works |
| "This market has ended." | Take your position out at the last price, then withdraw |
| "Your … market is not open yet." | Press **Finish launch**. See [launching](launching.md#if-a-launch-stops-half-way) |
| "Your close ended without a fill" | The price moved past your limit. Your position is unchanged. Ask again |
| "This buffer cannot take that amount now." | The insurance fund may be nearly emptied. See [staking in the insurance fund](launching.md#staking-in-the-insurance-fund) |
| Liquidity cannot be withdrawn | Someone still has an open position. See [your vault](launching.md#your-vault-liquidity) |

If something else breaks, tell us at the bottom of the **Try it** page (`/try`). Never send anyone your wallet's secret phrase.
