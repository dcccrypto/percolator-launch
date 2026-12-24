# Market creator guide (Lean beta)

> **Status.** Devnet beta. Nothing here is on mainnet. Read [risk-disclosures.md](risk-disclosures.md). Rules marked **(option B)** belong to percolator-lean PR #31 (not merged); devnet still runs the earlier RiskController build (v8c). See [README.md](README.md#status-of-option-b).

Anyone with a permit can launch a perp market on a price feed. You choose the terms, put in the first liquidity, and earn a share of trading fees. You also take real risks, and you hold fewer powers than you might expect. Both are listed here.

Terms:
- **Launcher**: the program that creates a market, pins its terms and splits its trading fees.
- **Price relay (FeedRelay)**: a program that copies a price from a feed (Pyth) into the market, and can carry funding with it.
- **Keeper**: a bot that sends the relay's price and funding updates on a schedule. Anyone may run one; the app's operator runs the main one.
- **Stale**: a price that is older than the market allows.
- **Dials**: the risk controller's settings (spread, leverage tiers, liquidity multiple, stress size).

## 1. Create a market

Creating is **two wallet approvals**:
1. Record and market: creates your launch record and the Core market. The oracle settings are only *named* here; they are pinned at birth.
2. One atomic transaction: price relay setup, insurance pool, first price update and activation.

The create form defaults to real funding through the relay when the deployment has one. You choose:
- **Price feed.** Only feeds that are fresh on the network are selectable; one stale for over 600 seconds on this network is disabled. On devnet, only BTC was fresh in testing; markets on SOL or ETH there could not trade. The relay accepts only **Pyth push** feeds.
- **Initial margin, maintenance margin, liquidation fee, trade fee, max move (speed limit), open-interest cap, price max age.** Form defaults: initial margin 10%, maintenance 5%, liquidation fee 0.5%, trade fee 0.1%, max move 0.5%, price max age 240 seconds (600 slots). Initial and maintenance margin, fees and the speed limit are fixed at birth and never change.
- **Price max age.** The market's staleness limit is a number of slots (about 0.4 s each). The Launcher requires 300 to 1,500 slots; for a market using the adapter class the floor is 316 slots, and the program refuses less (1095) even though the form accepts 300.

If the feed has not updated in the last 60 seconds the launch step is refused with nothing changed ("press Finish launch again in a minute"). The app retries by itself every 5 seconds for up to 3 minutes, with a countdown and a Cancel button.

**Who may create.** Where a BetaGate is pinned in the launcher config, you need a permit from the gate's authority and your launches must stay inside its caps (open-interest, minimum initial margin, max move, max staleness, markets per creator, trade fee). The app checks these before you sign. The deployed caps are not published in the sources behind this guide.

## 2. Enable trading

A launched market cannot be traded until you enable trading. Until then, nobody can open a position. Only the creator can do it, in **three wallet approvals**:
1. Risk controller set-up with its dials.
2. Two settlement ("receiver") accounts.
3. Your liquidity deposit (default **1,000 USDC**; each settlement account also takes 5 USDC).

By default the risk, liquidity-withdrawal and report authorities are all your wallet. The app refuses a set-up where the liquidity authority is not a real wallet, because the liquidity could never come out.

**Default dials** (editable in the form): spread = the smaller of 0.2% and what the market's margin leaves room for; top leverage = the smaller of 10× and the market's own limit; start leverage 2×; tiers at 5,000 / 20,000 / 100,000 USDC of backing; spread plus utilisation fee must be below initial margin minus maintenance margin.

- **Liquidity decides capacity.** A side can hold open interest of about *LP equity × liquidity multiple ÷ price*. With 1,000 USDC and the default multiple, BTC at $46,070.88 has room for about 0.0217 BTC per side. Orders above it are refused ("no room on this side"). Add liquidity for more capacity.
- **The fee rule (option B).** Spread must be at least twice the trade fee. The shipped setting (fee 10 bps, spread 20 bps) meets it exactly; the default spread (0.2%) satisfies the rule only for fees up to 0.1%, so if you raise the trade fee, raise the spread too. The create form does *not* check it before you sign; the program refuses a breach with 1023 at enable-trading and on later dial changes.
- **Dial changes.** The risk authority can change dials later with SetDials. Stress size is set between 20% and 50%. Raising it is itself a lock check; lowering it is refused while any holder is open (option B).
- **One setup per market.** The chain does not stop you from setting up a second risk controller on the same market. The client treats more than one as "ambiguous: do not trade". Do not do it.

## 3. Your liquidity, and the option-B lock

Your deposit is the market's LP money. It backs every trade and it can lose. Under option B it **cannot be withdrawn while any position is open** (even one atom), and a stress size cannot be lowered either. It lifts when all positions close, on wind-down or resolution, or when the market closes; in wind-down the stress limit and Core's margin still apply, so you may not get everything out. Full explanation with measured numbers: [LP guide](lp-guide.md#the-option-b-lock-explained-simply). Plan for it: if your market is popular, your deposit stays in until traders close.

## 4. Fees: what you earn and who gets the rest

- Every open charges the trade fee. **The fee does not go to your wallet directly.** A launched market's reward account is a launcher-owned account, and trading fees accrue there. *Distribute* then splits what has accrued (it needs no creator signature, so anyone can trigger it):
  - **protocol** share, to the protocol owner's token account;
  - **buffer** share, to the market's buffer pool (what stakers use);
  - **Earn vault** share, to the Earn vault;
  - **you**: the remainder, to your token account.
- The Earn share may be held back and paid out over time, and a share can fall back to the protocol if the buffer or vault cannot take it.
- The split is copied from the launcher config at launch and does not follow later config changes. The create form shows it before you sign ("Every trading fee is split automatically: you X, protocol Y, stakers Z, Earn vault W"). The percentages for the deployed devnet config are not published in the sources behind this guide; read them on the form.
- A trade fee below the config's floor is refused at launch. The floor is between 0.01% and 10%; the form shows the current one.
- Trade fee and fee split cannot be changed after birth. The fee recipient cannot be changed.
- Liquidation fees go to the liquidator, not to you.

## 5. Price relay: staleness, halts and what happens to your market

- The relay accepts a price only if the feed was updated less than **60 seconds** ago. On devnet the sponsored BTC feed posts every minute or two and each post is already 55 to 83 seconds old when it lands, so a relay update fits in a window of a few seconds. Updates outside it are refused as stale (300).
- **Keep the market cranked.** If the market's price is older than its staleness limit, **anyone** can start a wind-down; there is no exit window (Core a653dcf does not use that field), so anyone can then close the positions one at a time and resolve the market straight away. On devnet markets have been wound down this way. Opens and liquidations stop while the price is stale.
- **The halt switch is not yours.** A *guardian* can halt the relay: it stops publishing, the price ages, and after the staleness limit anyone can wind the market down. For launcher markets the guardian must be the launcher's **protocol owner** (in production, per a comment in FeedRelay.lean, a multisig vault), not the creator. Creators cannot halt, pause or unwind their market. A creator cannot change the oracle authority either: it is the relay (or adapter) account.
- The relay's funding is capped at most 1% per 8 hours on launcher markets. Funding is sent only when the averaged premium is above the deadband or a carried amount is owed, and only when the market is not empty.
- A relay market gets **no** Toly vault or AMM liquidity (those programs refuse relay feeds).
- An upgrade of the relay program could change what it writes, so its upgrade authority must be frozen or timelocked. That freeze is not done yet (see risk list).

## 6. What you can and cannot do

**You can:** create the market; set your risk and liquidity authorities; deposit and withdraw liquidity (under option B only when no position is open); change dials inside the rules; run or crank the relay; collect your share of fees through Distribute.

**You cannot:** change margins, fees, the speed limit, the oracle authority or the fee recipient after birth; halt or unwind the market; touch traders' collateral (their accounts belong to them); withdraw settlement-account top-ups held for holders; change a BetaGate's caps; lower the stress size while positions are open.

**Risks you take:**
- Your liquidity can lose to traders and, under option B, is locked while positions are open (on today's devnet build only the stress lock applies).
- A stale price winds your market down, and traders' positions are closed.
- A market on a thin feed or a small liquidity pool gives traders poor fills and costs them more than the fee; that reflects on you.
- If your own oracle or wallet is compromised, the speed limit is all that bounds a price move.

## 7. Add-ons you may see

- **BufferTranche**: you can be the junior first-loss depositor in your market's buffer (the app makes the creator's deposit the first one). Your junior is locked while stakers are in and a position is open. [LP guide §3](lp-guide.md#3-buffertranche-a-markets-loss-buffer).
- **Tranche-capable launcher config.** The devnet deployment now points at a launcher config with buffer cooldown 0 and delay 0, so a market can carry a buffer tranche. The older config (delay 300) is kept; the app lists only markets of the config it reads, so markets of the old config no longer appear in the list. With delay 0, direct stakers on the buffer pool can leave instantly; the design never counts such stake as protection.
- **Position NFT (PositionCustody)**: lets a trader sell their account as an NFT. Whoever holds the NFT owns the account behind it. It gives the creator no powers.
- **Earn vault**: a pooled vault with lower-risk and higher-risk shares; it receives a share of fees. [LP guide §4](lp-guide.md#4-earntranche-earn-vault).
- **LongTailVault**: not offered in the beta.
