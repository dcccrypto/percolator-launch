# Trouble shooting

Everything here is on Solana devnet, with test money. Nothing here is advice.

Most refusals say what to do.

| What you see | What to do |
|---|---|
| The wallet does not connect, or balances look empty | Set your wallet to **devnet** |
| "Your wallet is on Mainnet. …" | Switch it to devnet in the wallet's settings ([how](README.md#1-get-a-wallet-and-put-it-on-devnet)), then connect again |
| On a phone your wallet is not in the list | Press **Connect wallet**, then **Open in Phantom** or **Open in Solflare** |
| "The network is busy. Still trying." or "Some prices or balances are taking long to load" | Wait, the page goes on by itself |
| Your position is not on the page yet, or a part of the page is empty or grey | On a slow line that can take up to a minute. Your position stands |
| "Your wallet has no test USDC yet." | Open **More**, then **Get test money** |
| The faucet says no | A wallet that still holds half a grant cannot claim again. There are also daily and hourly limits |
| "The price passed your limit." / "Too slow." | Nothing happened. Press again |
| "This market's price is still catching up with the token's pools." | Opening waits. Closing still works |
| "This market's own price was last updated … ago." | Opening waits for the next price |
| "This market is full." | Try a smaller size |
| "No room right now" | This side can take nothing more at the moment. Wait, or pick another market. Closing works |
| "More than there is room for" | Press **Put in $…** under it, or type that amount or less |
| "Too much leverage for this market." | A smaller size, or more money behind it |
| "The price has just jumped, and the market's own price is still catching up." | Wait a few minutes and try again |
| "There is not enough margin for this order, on your side or the vault's." | Try **Close all**, or wait |
| "Fast trading is down." | Press **Close with your wallet**, then look at your position: after a sharp move [all or a part of it can stay open](trading.md#closing). Opening waits |
| "Your positions could not be read. Trying again." or "… could not be read just now." | Solana's nodes do not answer. Your position stands, and there is no **Close** button until they do. Wait. See [a close can wait](risks.md#a-close-can-wait) |
| "The network does not show the newest state of your account here yet. Nothing was sent." | Wait a moment, look at your position and press again |
| The bar at the bottom says **Reconnecting to Solana** or **Live price stopped** | Solana's nodes or our price servers do not answer now. Your position stands. Opening waits |
| "The answer got lost." | Look at your position before you press again |
| "This device may no longer trade." | Sign once with your wallet |
| "… is waiting for you" | Press **Send to wallet** |
| "Money can go to your wallet once the close is done." | Finish or cancel the close you asked for |
| "The money waits for you here: press Send to wallet." | The close stands. Press **Send to wallet** |
| "The part is closed, …" and its money stands behind what is still open | Press **Add money**, type the amount and press **Send** |
| "The market still owes you a gain." | Come back for it later. It stays yours. Until it is paid you cannot use it for a new or larger position |
| A market says **Closes only** | Nothing new can be opened there. Closing works as usual |
| "An order of yours failed because something was changed in your account meanwhile." | Opening waits: 10 seconds the first time, at most 15 minutes if it happens again and again. Closing works |
| "The price servers are busy." | Press again in a moment. After 20 failed orders within an hour they take one from you every ten seconds, closes too. To get out meanwhile, press **Close with your wallet**, then look at your position: after a sharp move it can stay open |
| "Your close is asked, and nobody has filled it yet." | Press **Finish it myself** and confirm in your wallet |
| "No price was agreed in time, so this close did not fill." | Press **Ask again** or **Cancel the close** |
| "This market has ended." | Press **Take it out**. The money goes to your wallet |
| "Your … market is not open yet." | Press **Finish launch**. See [launching](launching.md#if-a-launch-stops-half-way) |
| "Your close ended without a fill" | The price went past your limit, or more than 10 % worse for you than the market's price. Your position, or what is left of it, is still open. Ask again. Until the market's price has caught up, the same can happen again |
| "This fund cannot take that amount now." | The insurance fund may be nearly emptied. See [staking in the insurance fund](launching.md#staking-in-the-insurance-fund) |
| You cannot take money out of your vault | Someone still has an open position, it is the money you started with, or the vault is locked. See [your vault](launching.md#your-vault-liquidity) |
| "This vault is locked until 7 days after its creator's public notice." | Give notice under **My markets** > **Manage** if you have not, and try again after the date shown there. See [your vault](launching.md#your-vault-liquidity) |
| "This market has reached its end, so no new positions open." | You can still close yours |
| "The amount you started with could not be read, …" | Wait, the page asks again on its own |

If something else breaks, tell us at the bottom of the page `/try` (on the home page: **How to try it**). Never send anyone your wallet's secret phrase.
