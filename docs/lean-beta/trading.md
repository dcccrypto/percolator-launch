# Trading

Everything here is on Solana devnet, with test money. Nothing here is advice.

## One amount

You type an **Amount** and choose the leverage. There is no separate account to fill first. The slider under **Amount**, or **25%**, **50%**, **75%** and **All**, fill in a share of the money you can use. The order box shows:

| Line | What it means |
|---|---|
| **Position** | How large the position is |
| **You get in at** | The price your order is expected to fill at |
| **Cost to open** | How much worse than the price now that is, fee included. It can be more than the spread, the size cost and the fee under it: the order fills from the market's own price or the price servers', whichever is worse for you, and that can be off the price now |
| **Liquidation at** | The price at which your position is closed. A small position with enough money behind it can have none: the box then says **Liquidation price** None |
| **Leaves your wallet** | The USDC your wallet will show, fees included |
| **You pay at most** / **You get at least** (under **More about this order**) | A worse price than this is refused |

Your first order in a market also takes a little SOL for your account there. Most of it comes back. The price can move until the order fills.

On a computer the chart has drawing tools at its left. Their arrow hides them.

## Costs

- **Opening:** a spread, a size cost, and a trading fee of 0.1 %. The spread of a market is between 1 % and 3 %, set when it was launched.
- **Size cost:** nothing while your side stays under half of what the vault and the token's own pools allow (see [leverage and size](#leverage-and-size)). Above that the whole order costs more, at most 2 %. The limit a market got at launch can be smaller; it does not count here. The first trader of a market can pay it too, with a big order.
- **Closing:** no spread, no size cost, no trading fee. It fills at the price that is worst for you out of the two the price servers signed and the market's own price.
- **Turning round:** an order on the other side that is larger than your position closes it and opens the new one. The spread is then paid on all of it. Close first to pay it only on the new position.
- **Funding:** paid between longs and shorts while a position is open. It can change direction. The market's page shows it. While you pay it, it lowers the money behind your position and moves the liquidation price closer.

## Your position

Each market is separate. The money behind a position in one market does not protect a position in another. You hold one position in a market, long or short.

- **Add money**, at your position (on a phone: tap **Long** or **Short**, it is in the order box), puts more money behind it without making it larger. That moves the liquidation price further away. You can lose it too: what is left comes back when you close.
- What the position does not need can go back to your wallet, also under **Add money**.
- **Money that waits in a market goes behind your next position there, all of it**, also if you type a smaller Amount. To keep it apart, press **Send to wallet** first.
- Up to four devices may trade a market for you. **Browsers that may send orders here** lists them, and you can remove any of them. Whoever can use such a browser can trade your money in that market, and can lose it. Remove one you do not trust.

## Leverage and size

Each market has its own top leverage, at most 5×. A new market starts at 2× and can rise if its vault is large enough.

The top leverage can also fall, at once:

- when the vault holds less money;
- for a short time after the insurance fund got smaller;
- while positions are cut down because another account lost more than it had.

This does not close a position you have. It counts for new orders, and for how much money you can take out beside a position.

Room is limited. Each side of a market can be worth at most a fifth of the vault behind it, and less after the vault has lost money. It also depends on how much the token's own pools hold and trade. The order box says when there is less room than your order needs.

## Closing

Press **Close**, choose **All**, **50%** or **25%** (small parts are not offered), and press the button, for example **Close all** with the amount. The page shows what you get about. The order fills, and then your wallet asks once, to send the money to your wallet. If this browser may not trade the market yet, your wallet asks twice. With a part close, that part of the money behind the position goes to your wallet, as far as the market lets it go.

If the token's own pool is far from the price on the page, the app shows you what a close pays now and asks again.

**"… is waiting for you".** If money stays in a market, for example because you said no in your wallet, press **Send to wallet**. It is also listed under **Portfolio**. Your next order in that market uses it first. A gain the market still owes you cannot be sent yet, and you cannot use it to open a position or make one larger.

**If fast trading is down**, or the price servers refuse your close, press **Close with your wallet**. Your wallet asks the network to close all of the position at the next price, usually in 10 to 20 seconds. You cannot open a position while fast trading is down.

**Pressing it does not mean you are out.** After a sharp move, all or a part of your position can stay open:

- The next price is past your limit: nothing is closed. The limit is 10 % past the market's price or the token's price when you press, whichever is worse for you.
- The next price is more than 10 % worse for you than the market's price: only a part may close, or nothing.

Look at your position. If it is still there, ask again. The market's price catches up with the token's, usually in a few minutes, and until then the same can happen again. If your close is still waiting after about 30 seconds, you can cancel it. Once the position is closed, press **Send to wallet** for your money.

**If an asked close does not fill**, the page offers **Finish it myself** (one more wallet approval). If it ran out, press **Ask again** or **Cancel the close**. While your asked close is open, no money can go to your wallet.

A close can also have to wait: see [risks and limits](risks.md#a-close-can-wait).

## When a position is closed without you

- **Your margin is too small.** The line is shown as **Liquidation at**. For a token market it is 12.5 % of the position. Under 10 % at the market's own price, the position is closed even if the token's price has already come back. It is closed 0.5 % worse than the market's price, or at the token's price if that is worse for you. What is left stays yours. In a sharp move that can be nothing.
- **The vault lost too much, or is small for what is open.** Positions can be closed, in part or whole, at the token's last price (it can be about a minute old), or at the market's price if that is worse for you. It is at most 10 % worse than the market's price, without a fee. What you gained up to that price is yours.
- **One side grew to more than half of the vault.** The part above can be closed against the other side, at most 1 % from the market's price, without a fee.
- **Another account lost more than it had.** Your position can be made smaller, even to nothing. The rest of your money stays yours.
- **The creator gave notice and the date has come.** Nobody can open. Anybody can close your position, without the liquidation fee, at the market's price or the token's, whichever is worse for you, while the two are within 1 % of each other. Do not count on that 1 %: from a day after the date a close can be taken however far apart they are, at up to 1 % from the market's price, and a gain that the market's price has not reached yet is lost then. A position under its margin, or in a vault at its stop, can be closed as on any day. The market's page and your portfolio show the date from the day of the notice on. **Take your profit before it:** after it a win may not be paid in full. The market's price can stop where the vault may lose no more, and your gain ends there, also if nobody closes you. In our tests a win of $9,500 on a position of $1,900 became $1,706.

Money left after such a close waits for you in the market: press **Send to wallet**.

A market marked **Closes only** takes no new positions. Closing still works there.

There are no limit orders, no take profit and no stop loss.
