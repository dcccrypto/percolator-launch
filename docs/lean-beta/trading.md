# Trading

## Before you press

The order box shows:

| Line | What it means |
|---|---|
| **You get in at** | The price your order is expected to fill at |
| **Cost to open** | How much worse than the price now that is, fee included |
| **Liquidation at** | The price at which your position is closed |
| **You pay at most** / **You get at least** (under **More about this order**) | A worse price than this is refused |

The price can move until the order fills.

## Costs

- **Opening:** a spread, a size cost, and a trading fee of 0.1 %. The spread of a market is between 1 % and 3 %, set when it was launched.
- **Size cost:** nothing while your side stays under half of its room. Above that the whole order costs more, at most 2 %. The first trader of a market can pay it too, with a big order.
- **Closing:** no spread, no size cost, no trading fee. It fills at the price that is worst for you out of the two the price servers signed and the market's own price.
- **Funding:** paid between longs and shorts while a position is open. It can change direction. The market's page shows it.

## Your money in a market

Each market keeps your money apart. Money in one market does not protect a position in another. You hold one position in a market, long or short.

- **Deposit** adds money. More money behind a position moves its liquidation price further away.
- **Withdraw** takes money out, and only your wallet can do it. With a position open you can take out only what is shown as **Free**.
- Up to four devices may trade a market for you. **Devices that may trade** lists them, and you can remove any of them.

## Leverage and size

Each market has its own top leverage, at most 5×. A new market starts at 2× and can rise if its liquidity is large enough.

Room is limited. Each side of a market can be worth at most a fifth of the liquidity behind it, and less after the liquidity has lost money. It also depends on how much the token's own pools hold and trade, and it grows hour by hour from a small start. The order box shows how much you can open (**up to**).

## Closing

Press **Close**, then **Close all**, or **25%** / **50%** for a part (small parts are not offered). If the token's own pool is far from the price on the page, the app shows you what a close pays now and asks again.

**If fast trading is down**, press **Close with your wallet**. The wallet asks the network instead, and the close usually fills in 10 to 20 seconds. It fills at the next price, at most 10 % worse than the price when you ask; past that nothing is closed and you can ask again. You can cancel it after 20 seconds. You cannot open a position while fast trading is down.

A close can also have to wait: see [risks and limits](risks.md#a-close-can-wait).

## When a position is closed without you

- **Your margin is too small.** The line is shown as **Liquidation at**. For a token market it is 12.5 % of the position. Under 10 % at the market's own price, the position is closed even if the token's price has already come back. What is left stays yours. In a sharp move that can be nothing.
- **The market's liquidity lost too much, or is small for what is open.** Positions can be closed, in part or whole, at the token's last price (it can be about a minute old), at most 10 % worse than the market's price, without a fee. What you gained up to that price is yours.
- **One side grew to more than half of the liquidity.** The part above can be closed against the other side, at most 1 % from the market's price, without a fee.
- **Another account lost more than it had.** Your position can be made smaller, even to nothing. The rest of your money stays yours.

A market marked **Closes only** takes no new positions. Closing and withdrawing still work there.

There are no limit orders, no take profit and no stop loss.
