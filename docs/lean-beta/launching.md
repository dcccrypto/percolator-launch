# Launching a market and providing liquidity

A market has one source of liquidity: the person who launches it. **Your liquidity is the other side of every trade.** You earn the spread and fees, and you lose when traders win. You can lose all of it. Read [risks and limits](risks.md) first.

## Which tokens qualify

Open **Launch** and search by name or mint address. The app says for each token whether it can have a market, and why not. It needs, among other things:

- at least $25,000 in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count);
- one pool with at least $5,500 on each side (the token, and SOL, USDC or USDT) near the price;
- 24 hours of trading or more;
- for an unverified token, nobody able to mint more of it or freeze holders.

Check the mint address, not the name.

## What you choose

| Choice | Range | What it does |
|---|---|---|
| **Liquidity** | at least 100 USDC; the app offers up to 1,000, less for a thin token | More lets traders hold more and, from $5,000, use more leverage |
| **Loss buffer** | at least 50 USDC, 200 offered | Pays first when a trader owes more than they have |
| **Spread** | 1 % to 3 % | Traders pay it on opening. It goes into your liquidity. **Cannot be changed later** |
| **Leverage cap** | 2× to 5× | The market never goes above this |

A market opens at 2×. With $5,000 of liquidity it can reach 3×, with $20,000 it can reach 5×. It gets there one step at a time.

You also pay SOL for the accounts, and once per token for its price feed. The page shows the total before you press **Launch**.

## If a launch stops half way

Come back to **Launch** and press **Finish launch**. Do not start a second one. If it stopped before the market had its price, finish it in the same browser; in another browser you have to launch again.

## What you earn

- **Spread:** into your liquidity.
- **Trading fees:** today 68 % to you, 12 % to the market's loss buffer, 20 % to the protocol. **This split is due to change** so that a part goes into your liquidity. The launch page shows the split your market will get under **You earn**, and a market keeps the split it was made with.
- Your liquidity is the other side of each trade, so it pays the 0.1 % fee too.

Your own part of the fees is sent to your wallet once a market has collected $1. On **My markets** (under **Portfolio**) you can press **Claim** at any time.

## Taking your money out

**Liquidity:** on **My markets**, **Withdraw liquidity**. You can take it out only while nobody has an open position on the market. While anyone does, all of it stays in, **with no time limit**. One tiny position is enough, and you cannot close it for them. Records left by finished positions can hold it a few minutes longer. If the market has had no price for more than a day, you can end it there: everyone leaves at its last price.

**Loss buffer:** ask for it back. It can leave 4,500 slots (roughly 18 to 30 minutes) after you ask. Until you take it out it still pays losses.

## Adding to another market's loss buffer

Anyone can, under **Loss buffer** on the market's page. The buffer gets a part of the fees, and a crash can take all of it.
