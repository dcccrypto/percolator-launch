# Risks and limits

**This is a beta on a test network (Solana devnet), with test money only. Nobody outside the project has audited it. Nothing here is advice.**

The figures on this page come from our own tests. They are measurements, not limits, and they can change before launch and after it.

## A thin token can be pushed

A market follows the price of the token's own pools. Whoever pays can move that price, and in a thin token it is cheap. The market cannot tell a push from any other move.

**If the vault is yours, you can lose a part of it to a pushed price.** The app does not let you take your starting money out while the market is open. From a [locked vault](launching.md#your-vault-liquidity) you can take nothing until 7 days after a public notice. Traders can still win from it meanwhile: about half in the worst week we tested, and more is possible. **After the closing date** anybody can close positions, and it can happen while the market's price is still behind the token's. Somebody with a long and a short can use that: in our tests it took up to $1,688 of a $10,000 vault, and more is possible.

- Someone who can move the price can win about a tenth of the vault, and about a tenth more each day. Here a day is 216,000 slots, about 14 hours on devnet now.
- In a quick run they won about a sixth (up to 18.1 %). In longer runs they won up to 23.5 % in 17 hours, 28.3 % in 34 hours, 30.3 % in 31 hours while nobody looked, and 35.2 % in 51 hours. No upper limit is proved.
- **Somebody who has a token's whole price for a day or more can take 30 to 36 % of the vault.**
- A service of ours closes winning positions when the vault has lost too much. The market's price waits for those closes: nobody can open meanwhile, and a trader on the losing side cannot close while the price is more than 10 % away. In our tests with the service working, the longest wait was under two minutes, and a trader on the losing side could close again after less than three. Without it the wait lasts as long as the closes take, and after some closes made outside the app the price stands until somebody looks.

With a single move, one side full and that service working: a rise of 10 % cost the vault 2 %, a rise of 50 % cost 10 %, and a fall to zero cost 20 %. A rise of 100 times cost about 17 %, because winning positions are closed on the way.

## A position can be closed early

This applies to winners too. When the vault has lost more than a fifth of what is left, or holds a position worth more than half of its money, positions against it can be closed at once. The price is at most 10 % worse than the market's. When one side grows past half of the vault, the part above can be closed against the other side, at most 1 % from the market's price.

Under the margin line you can lose everything left, if the token's price is far on the other side of the market's price at that moment.

**In a fast crash, a position near the margin line can end with nothing.** While it still has 10 % at the market's price, it is not closed until the market's price is within 1 % of the token's. That protects you from a short push. But if the fall goes on, nothing may be left. In 28 of 340 test cases it ended with nothing, where an earlier close would have left 1.8 % to 5.7 % of the position.

**After a creator's notice** on a market with a locked vault, anybody can close you from 7 days after it: while you are over the margin line, at up to 1 % from the market's price (up to 10 % if the vault is at its stop, as on any day). It can happen while the market's price is still behind the token's, and what you would have won by the rest of that run is lost then. Under the margin line a close can leave nothing. From a day after the date, the rule above that holds a close until the market's price is within 1 % of the token's is not promised: do not count on it. The market's page and your portfolio show the date from the day of the notice on.

## A close can wait

- **After a jump of more than 10 % against you**, a close can be refused until the market's price has caught up. In 16 test runs on real prices of thin tokens this happened to 6 of 6,929 closes, for one to six minutes each. A part can be refused where closing all of it works.
- While positions are open, the market's price moved by up to 12.4 % in 150 slots (roughly 36 to 60 seconds) in our tests, and once by 13.4 %. The rule allows 14.3 %.
- **After a jump of more than 1 %, opening waits.**
- **If fast trading is down**, you can close with your wallet, but that still needs prices to arrive. **It may not get you out.** After a sharp move it can end with nothing closed, or only a part: it does not wait for the market's price to catch up. Look at your position and ask again. See [closing](trading.md#closing).
- **The price can stop.** Our price servers read Solana through the same few providers. While the main one is away there can be no price: nobody can open, and closes wait.
- **If Solana's nodes do not answer**, your position stands, but you may not be able to close it until they do. A page you open anew cannot show your position or its **Close** button. A trade page that is already open can still send a **Close** for about 12 seconds after it last read the network. After that it says that nothing was sent. **Close with your wallet** needs the network too. If a close went out and you do not know what became of it, look at your position when the network is back, before you press again.
- **If no price arrives for 9,000 slots** (over half an hour, on a token market launched now), anyone can end the market on the network. The app offers it for a market that others trade in only after a day. Every trader then leaves at the last price. It cannot be undone, and a locked vault stays locked.

## Devices and orders

Adding or removing a device cancels an order of yours that has not filled yet, and can cancel a close you asked for with your wallet. Look at your position afterwards. Orders that another allowed device has signed ahead, for later, stay good. Orders signed by a device you have removed are refused.

After a reload during **Deposit and long**, the page's notice about it is not always right. It can name money that you have since taken out elsewhere, or say that nothing was opened although your order filled and the account was closed and opened again on another device, or while a copy of the tab still has the order on its way. It names no market, and a press that is then refused still takes it off the page, or keeps it from being shown at all. Read the figures of the market itself before you press again. Long after the press, a deposit that the chain has not yet confirmed can be treated as not having happened, and the page then says nothing about it.

## Gains are not promised

A market pays only from its own money. A gain waits until the losing side has paid. Until then it cannot go to your wallet, and you cannot use it to open a position or make one larger. The losers may not be able to pay in full.

When losses use up a market's insurance fund, the market closes and everyone is settled. What a stake in it can lose is in [staking in the insurance fund](launching.md#staking-in-the-insurance-fund).

## Who can change things

- The programs can be upgraded. The project holds the upgrade keys, so it can change the rules, and could lock or take the money the programs hold. With those keys it can also undo a vault's lock.
- Prices come from our price service and stop while it is away.
- The protocol can halt a market's price. New positions then stop.
- Anyone can launch a market. Check the mint address.

## Other limits

- There is no shared margin between markets.
- No limit orders, take profit or stop loss.
- After a very deep fall (more than about 90 %) a market has little room left. Holders can still leave.
- If a token falls by about 99.9 % after its market was launched (99 % for one that was very cheap then) while somebody has a position, the market's price stops moving. It does not come back, even if the token does. No new positions can open, and the way out is for the market to end.
- The price servers see an order before it fills.
- After the date in a creator's notice, the page still lets you add money behind a position you still have in that market. Nothing new can be opened with it. Do not add any then: close the position. No new stake can be added to its insurance fund then, and a stake that is in it can still be used up by the losses of positions that are open.
- A token's picture comes from hosts we do not run. While many of them are away, another token can show its letter instead of its picture, for a long time where nothing caches pictures in front of the site.
- Some closes that you did not ask for are missing in the history, or stand there without side and price, sometimes without size too: when an account lost more than it had, when a market ended, and one of the two when positions are closed against each other. Your position and your money are read from the chain and stay right.
