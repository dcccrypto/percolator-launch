# Percolator on devnet: start in 5 minutes

Percolator lets you trade a token with leverage, long or short, or launch a market for a token yourself. Everything here runs on Solana devnet with test money. Nothing here is advice. Test USDC has no value, and test markets can be reset at any time. This is beta software that nobody outside the project has audited.

## 1. Get a wallet and put it on devnet

No wallet yet? Install Phantom, Solflare or Backpack: on a computer as a browser extension, on a phone as an app. **On a phone, open this site inside the wallet's own browser:** press **Connect wallet**, then **Open in Phantom** or **Open in Solflare**.

Then switch the wallet to devnet:

- **Phantom:** Settings, Developer Settings, Testnet Mode, Solana Devnet.
- **Solflare:** Settings, Network, Devnet.
- **Backpack:** Settings, Preferences, Solana, RPC Connection, Devnet.

## 2. Get test funds

Open **More**, then **Get test money** (`/faucet`), connect your wallet and press **Get free test money**. SOL, for network fees, comes only when your wallet is low on it. More devnet SOL: [faucet.solana.com](https://faucet.solana.com).

## 3. Make a trade

1. Open **Trade** and pick a market.
2. Choose **Long** (you gain when the price rises) or **Short** (you gain when it falls).
3. Type an **Amount**. That is what leaves your wallet for this trade, fees included, plus a little SOL, most of which comes back. Money already waiting in that market is used first. Choose the leverage: more of it makes the position larger, and it is closed sooner when the price goes against you. The smallest order is $5, leverage included.
4. Press the button. Your wallet asks you to confirm. The first approval also lets this browser send orders in this market. It can never take money out: only your wallet can. But whoever uses that browser can trade your money in that market, and lose it.
5. To get out, press **Close**, then **Close all**. Your wallet asks once more, to send you the money. If you say no, the money waits in the market: press **Send to wallet**.

## More

The vault is the other side of every trade and earns or loses with it; the insurance fund only pays when a trader cannot.

- [Trading](trading.md)
- [Launching a market](launching.md)
- [Your vault (liquidity)](launching.md#your-vault-liquidity)
- [Staking in the insurance fund](launching.md#staking-in-the-insurance-fund)
- [Risks and limits](risks.md)
- [Trouble shooting](troubleshooting.md)

Tell us what broke at the bottom of the page `/try` (on the home page: **How to try it**).
