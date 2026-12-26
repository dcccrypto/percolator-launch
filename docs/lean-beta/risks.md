# Risks and limits

**This is a beta on a test network. Nobody outside the project has audited it. Test money only.**

The figures on this page come from our own tests. They are measurements, not limits, and they can change before launch and after it.

## A thin token can be pushed

A market follows the price of the token's own pools. Whoever pays can move that price, and in a thin token it is cheap. The market cannot tell a push from any other move.

**If you provide liquidity, you can lose a part of it to a pushed price:**

- Someone who can move the price can win about a tenth of the liquidity, and about a tenth more each day.
- In one long run they won about a sixth. Holding both sides they won more: at a price move of 1,000 times, 22.7 % when our service checked the market every 5 slots and 38.6 % when it checked every 50. No upper limit is proved.
- These figures need a service that keeps checking the market. We run one. **If nobody checks for more than 75 slots, again and again, all of the liquidity can be lost.**

With a single move, one side full and that service working: a rise of 10 % cost the liquidity 2 %, a rise of 50 % cost 10 %, and a fall to zero cost 20 %. A rise of 100 times cost about 17 %, because winning positions are closed on the way.

## A position can be closed early

This applies to winners too. When the liquidity has lost more than a fifth of what is left, or holds a position worth more than half of its money, positions against it can be closed at once. The price is at most 10 % worse than the market's. When one side grows past half of the liquidity, the part above can be closed against the other side, at most 1 % from the market's price.

Under the margin line you can lose everything left, if the token's price is far on the other side of the market's price at that moment.

## A close can wait

- **After a jump of more than 10 % against you**, a close can be refused until the market's price has caught up. In 16 test runs on real prices of thin tokens this happened to 6 of 6,929 closes, for one to six minutes each. A part can be refused where closing all of it works.
- The market's price moves at most 10 % in 150 slots (roughly 36 to 60 seconds).
- **After a jump of more than 1 %, opening waits.**
- **If fast trading is down**, you can close with your wallet, but that still needs prices to arrive.
- **If no price arrives for 4,500 slots** (roughly 18 to 30 minutes), anyone can end the market. Everyone then leaves at the last price. It cannot be undone.

## Gains are not promised

A market pays only from its own money. A gain waits until the losing side has paid, and it cannot be withdrawn until then. The losers may not be able to pay in full.

When the loss buffer runs out, the market closes and everyone is settled.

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
