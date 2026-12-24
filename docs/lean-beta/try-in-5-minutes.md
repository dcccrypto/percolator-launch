# Try Percolator in 5 minutes

**Devnet only, test money only.** Everything on this site runs on Solana devnet. Test USDC and devnet SOL have no real value, and balances or markets can be reset without notice. Read [risk-disclosures.md](risk-disclosures.md) before you rely on any behaviour.

This walk takes a fresh wallet from zero to a closed trade and withdrawal.

## Step 1. Put your wallet on Solana devnet

Switch your wallet network to devnet before connecting:

* **Phantom:** Settings, Developer Settings, Testnet Mode, Solana Devnet.
* **Solflare:** Settings, Network, Devnet.
* **Backpack:** Settings, Preferences, Solana, RPC Connection, Devnet.

## Step 2. Get test USDC and devnet SOL

1. Open `/faucet` (or `/try` and press **Open faucet**) and connect your wallet.
2. Press **Get test USDC and SOL**. The faucet sends test USDC (default 1,000 USDC, configurable up to 10,000 USDC by the operator) and tops up your wallet's SOL up to 0.25 SOL so you can pay network fees.
3. Wait for the confirmation note, then follow **Go to trade**.

If the faucet says you already hold enough test USDC (half a grant or more), spend some first. If you need extra devnet SOL, use [faucet.solana.com](https://faucet.solana.com).

## Step 3. Deposit into your trading account

1. Open `/markets` and pick a live BTC, ETH, or SOL market with status **Trading**.
2. In the **Trading account** panel beside the order ticket (or on `/portfolio`), type a USDC amount and press **Deposit**.
3. Approve the transaction in your wallet. The first deposit creates your trading account on chain.

## Step 4. Open your first trade

1. Choose **Long** (gains if price rises) or **Short** (gains if price falls).
2. Type a size in the asset or switch the unit toggle to **USD**, or press one of the preset percentage buttons (10%, 25%, 50%, 90%) or move the leverage slider.
3. Check the **Est. fill / limit** line and **Fee / spread** line. Opening orders carry a 1% price-limit tolerance so a fill worse than the limit is refused.
4. Press **Long** or **Short** and approve in your wallet.

Your open position appears in the **Positions** tab below the chart with its size, notional, PnL, position health, and estimated liquidation price.

## Step 5. Close your position

1. Press **Close long** or **Close short** on the order ticket (or in the **Positions** tab).
2. Approve the transaction in your wallet. Closing trades are sent as reduce-only orders with no price limit.

## Step 6. Withdraw your test USDC

1. In the **Trading account** panel, enter an amount in the withdraw box, or leave it blank to withdraw all free collateral.
2. Press **Withdraw** (or **Withdraw all**) and approve in your wallet.

A gain that has not been paid into your account yet cannot be withdrawn until the market pays it out (once losing positions are refreshed).

## Optional. Launch your own market

Open `/create`, pick BTC, ETH, or SOL, adjust leverage, liquidity (default 1,000 USDC), and trading fee, then press **Launch market**. Launching takes about 0.015 SOL for rent and fees and finishes in 2 wallet approvals (3 if your wallet signs one transaction at a time). See [creator-guide.md](creator-guide.md).

## Stuck on a step?

See [troubleshooting.md](troubleshooting.md) for declined wallet prompts, stale prices, stuck launches, and rate limits.

## Feedback

Tell us what broke or felt unclear on `/try` using the **Tell us what broke** box (8 to 1,500 characters; up to 5 messages per address per hour). You can also post public questions or ideas to `@PercolatorTrade` on X.
