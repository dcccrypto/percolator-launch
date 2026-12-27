# Risks and limits

**This is a beta on a test network. Nobody outside the project has audited it. Test money only.**

The figures on this page come from our own tests. They are measurements, not limits, and they can change before launch and after it.

## A thin token can be pushed

A market follows the price of the token's own pools. Whoever pays can move that price, and in a thin token it is cheap. The market cannot tell a push from any other move.

**If the vault (liquidity) is yours, you can lose a part of it to a pushed price:**

- Someone who can move the price can win about a tenth of the liquidity, and about a tenth more each day. Here a day is 216,000 slots, about 14 hours on devnet now.
- In a quick run they won about a sixth (up to 17.8 %). In longer runs they won up to 23.7 % in 17 hours, 29.5 % in 36 hours and 35.9 % in 52 hours. No upper limit is proved.
- **Somebody who has a token's whole price for a day or more can take 30 to 36 % of the liquidity.**
- A service of ours closes winning positions when the liquidity has lost too much. The market's price waits for those closes. If the service is slow or away, nobody can open meanwhile, and a trader on the losing side may be unable to close.

With a single move, one side full and that service working: a rise of 10 % cost the liquidity 2 %, a rise of 50 % cost 10 %, and a fall to zero cost 20 %. A rise of 100 times cost about 17 %, because winning positions are closed on the way.

## A position can be closed early

This applies to winners too. When the liquidity has lost more than a fifth of what is left, or holds a position worth more than half of its money, positions against it can be closed at once. The price is at most 10 % worse than the market's. When one side grows past half of the liquidity, the part above can be closed against the other side, at most 1 % from the market's price.

Under the margin line you can lose everything left, if the token's price is far on the other side of the market's price at that moment.

## A close can wait

- **After a jump of more than 10 % against you**, a close can be refused until the market's price has caught up. In 16 test runs on real prices of thin tokens this happened to 6 of 6,929 closes, for one to six minutes each. A part can be refused where closing all of it works.
- The market's price moves at most 10 % in 150 slots (roughly 36 to 60 seconds).
- **After a jump of more than 1 %, opening waits.**
- **If fast trading is down**, you can close with your wallet, but that still needs prices to arrive.
- **If no price arrives for 9,000 slots** (over half an hour, on a token market launched now), anyone can end the market. Everyone then leaves at the last price. It cannot be undone.

## Devices and orders

Adding a new device does not cancel orders that your wallet or another allowed device has already signed. Orders signed by a device you have removed are refused.

## Gains are not promised

A market pays only from its own money. A gain waits until the losing side has paid, and it cannot be withdrawn until then. The losers may not be able to pay in full.

When a market's insurance fund runs out, the market closes and everyone is settled. What a stake in it can lose is in [staking in the insurance fund](launching.md#staking-in-the-insurance-fund).

## Who can change things

- The programs can be upgraded. The project holds the upgrade keys, so it can change the rules, and could lock or take the money the programs hold.
- The protocol can halt a market's price. New positions then stop.
- Anyone can launch a market. Check the mint address.

## Other limits

- There is no shared margin between markets.
- No limit orders, take profit or stop loss.
- After a very deep fall (more than about 90 %) a market has little room left. Holders can still leave.
- If a token's price falls under $0.000112, the market's price stops moving. No new positions can open, and the way out is for the market to end.
- The price servers see an order before it fills.
