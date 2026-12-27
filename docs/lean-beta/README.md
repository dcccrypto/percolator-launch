# Percolator on devnet: start in 5 minutes

Percolator lets you trade a token with leverage, long or short, or launch a market for a token yourself. Everything here runs on Solana devnet with test money. Test USDC has no value, and test markets can be reset at any time. This is beta software that nobody outside the project has audited.

## 1. Put your wallet on devnet

- **Phantom:** Settings, Developer Settings, Testnet Mode, Solana Devnet.
- **Solflare:** Settings, Network, Devnet.
- **Backpack:** Settings, Preferences, Solana, RPC Connection, Devnet.

## 2. Get test funds

Open **More**, then **Get test money** (`/faucet`), connect your wallet and press **Get free test money**. SOL, for network fees, comes only when your wallet is low on it. More devnet SOL: [faucet.solana.com](https://faucet.solana.com).

## 3. Make a trade

1. Open **Trade** and pick a market.
2. Choose **Long** (you gain when the price rises) or **Short** (you gain when it falls).
3. **You put in** is the money for this one market. **Position size** is how large the position is.
4. Press the button. The first time, your wallet asks once. That approval also lets this browser trade this market. The browser can never withdraw.
5. To get out, press **Close**, then **Close all**. Then **Withdraw all**.

## More

The vault is the other side of every trade and earns or loses with it; the insurance fund only pays when a trader cannot.

- [Trading](trading.md)
- [Launching a market](launching.md)
- [Your vault (liquidity)](launching.md#your-vault-liquidity)
- [Staking in the insurance fund](launching.md#staking-in-the-insurance-fund)
- [Risks and limits](risks.md)
- [Trouble shooting](troubleshooting.md)

Tell us what broke at the bottom of the **Try it** page (`/try`).
