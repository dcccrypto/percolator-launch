# Launching, your vault and the insurance fund

Everything here is on Solana devnet, with test money. Nothing here is advice.

A market has one source of liquidity: the person who launches it. That money is the market's **vault**. **The vault is the other side of every trade and earns or loses with it; the insurance fund only pays when a trader cannot.** You can lose all of your vault. Read [risks and limits](risks.md) first.

## Which tokens qualify

Open **Launch** and search by name or mint address. The app says for each token whether it can have a market, and why not. It needs, among other things:

- at least $25,000 in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora. A pool counts for at most twice its smaller side, and not at all when we find that one owner, or three, could empty it or leave too little in it (except the few we let in by name). DLMM pools do not count, and who owns them is not checked, also where a price reads one;
- one pool with at least $5,500 on each side (the token, and SOL, USDC or USDT) near the price;
- 24 hours of trading or more;
- for an unverified token, nobody able to mint more of it or freeze holders.

Check the mint address, not the name.

## What you choose

The page shows the **Vault**. The other three are under **Details**, already filled in.

| Choice | Range | What it does |
|---|---|---|
| **Vault** | at least 100 USDC; the app suggests up to 1,000, less for a thin token | More lets traders hold more and, from $5,000, use more leverage |
| **Insurance fund** | at least 50 USDC, 200 offered | Your stake in the market's [insurance fund](#staking-in-the-insurance-fund) |
| **Spread** | 1 % to 3 % | Traders pay it on opening. It goes into your vault. **Cannot be changed later** |
| **Leverage cap** | 2× to 5× | The market never goes above this |

A new market locks its **Vault**: it stays in until at least 7 days after your public notice. See [your vault](#your-vault-liquidity).

A market opens at 2×. With $5,000 of liquidity it can reach 3×, with $20,000 it can reach 5×. It gets there one step at a time. It falls again at once if the vault drops below that money, and for a few other reasons: see [leverage and size](trading.md#leverage-and-size).

You also pay SOL for the accounts, and once per token for its price feed. The page shows the total before you press **Launch**. Treat that SOL as spent: the app has no way to give it back.

## If a launch stops half way

Do not start a second market. Come back to **Launch** and press **Finish launch**.

- If the page closed while the price feed was still being paid or started, there may be no **Finish launch** yet. Press **Launch** again: a feed that is paid for is not paid again.
- If it stopped before the market had its price, finish it in the same browser. In another browser you have to launch again. The SOL paid for the first market's accounts is then lost. A stake already in its insurance fund stays yours; [staking in the insurance fund](#staking-in-the-insurance-fund) says when this site offers it back.

## What you earn

- **Spread:** into your vault.
- **Trading fees:** a market launched with the split of four parts pays 48 % into your vault, 16 % to you, 16 % to its insurance fund and 20 % to the protocol. Markets launched before that split pay 68 % to you, 12 % to the insurance fund and 20 % to the protocol. The launch page shows the split your market will get (**Details**, then **You earn**), and a market keeps the split it was made with.
- Your vault is the other side of each trade, so it pays the 0.1 % fee too.

A service of ours sends your own part of the fees to your wallet once a market has collected $1; nothing on chain makes sure of it. If your usual token account cannot take it (frozen, or no longer yours), it goes to another account of yours. If an account has to be made for you first, that waits for $5. On **My markets** (under **Portfolio**) you can press **Claim** at any time.

## Your vault (liquidity)

What you choose as **Vault** goes into your market's vault. It is the other side of every trade: it earns the spread and your part of the fees, and it pays what traders win. Only you, the market's owner, can take money out of it. This site lets only you add to it, but the programs let anybody pay into it.

**Adding:** on **My markets** (under **Portfolio**), press **Manage** on your market, then **Add**.

**Taking it out:** there, choose **Take out** and press **Withdraw**.

**Newer markets lock the vault.** On **My markets**, press **Manage**: a locked vault says so there, and **Give notice** is there. A locked vault gives nothing back until 7 days after you give that public notice: not your starting money, not gains, not money added later. The notice cannot be taken back. From the date it sets nobody can open, and anybody can close the positions that are left: the same page lists them with a button, up to 7 at a time, yours with them if you have one. You can take your money out once nobody has a position, **and there is no time limit on that wait**. The program closes a position only at a recent price, and can refuse while the market's price is far from the token's: then try again later. If no price comes at all, the market has to end first. The market ending does not free it sooner. The fees that go to your wallet are still sent there; the part that goes into the vault is locked with it.

The next two paragraphs are about markets **without** the lock.

**The money you start with stays in while the market is open.** Only what is above it is offered, so nothing while the vault holds less. It is free once the market has ended, or has had no price for a day. This is a rule of the app; the program does not hold it.

You can take money out only while nobody has an open position on the market. An old price does not stop it. While anyone does, all of it stays in, **with no time limit**. One tiny position is enough, and you cannot close it for them. Records left by finished positions can hold it a few minutes longer; if the page offers **Settle open positions**, press it.

With or without a lock, you cannot end a market that has a price. After more than a day without one you can end it there, and everyone leaves at its last price. A locked vault stays locked through that. On the network anyone can do that sooner, see [risks and limits](risks.md#a-close-can-wait).

What you put into the insurance fund at launch is a stake and can be lost like anyone's. It does not leave like anyone's: see **If you launched the market** below.

## Staking in the insurance fund

Each market has an insurance fund. The vault is the other side of every trade and earns or loses with it; the insurance fund only pays when a trader cannot. The fund pays first when a trader owes more than they have, and it earns a part of the market's trading fees. Anyone can stake test USDC in it, from $1, on the **Stake** page in the menu, or on the market's page under **Insurance fund**: behind **Info** (the list button beside the price), on a phone in the **Vault** tab.

**What it earns:** 16 % of the market's trading fees on a market launched with the split of four parts, 12 % on one launched before, shared by everyone in the fund. The **Stake** page shows each market's share. A yearly figure there is the past 7 days, not a promise. A market keeps the split it was made with. Nothing is promised: with no trading there are no fees. A fund with almost nothing in it gets no share.

**What it can lose:** all of it. A crash can take the whole fund. How much survives depends on a service that closes broke accounts within seconds. We run one; nothing on chain makes sure of it. If losses use up the fund, the market closes.

**Adding more:** press **Deposit** on your stake and type how much. Once a market has passed its closing date, this site takes no new stake for it; what is in comes out as described here. Until it is out, the fund still pays losses of positions left open, up to all of it.

**Waiting time:** press **Withdraw** on your stake, type how much (or **Max**) and press **Ask for …**. You can take that out 4,500 slots (roughly 18 to 30 minutes) later, by pressing **Withdraw** again. The rest stays in. Until then you cannot add to that stake or ask for more.

- Until you take it out, it still pays losses.
- **If you launched the market,** what you first put in stays in while the market runs, and after it ends until it is settled or no position is open. After a day without a price, or 7 days after your public notice, you can ask for it when no position is open. What your stake is worth above it you can ask for as anyone does. This is a rule of this site for now; the program does not hold it. **Where the launch page said that the program holds it,** the program itself refuses to give it back until the market has ended and is settled, or until 7 days after your public notice and nobody has a position. Then you ask for all of it at once, gains that come after you ask stay behind unless the market has been settled, and a request cannot be taken back. The **Stake** page says when the program holds your stake.
- Until the market is settled, a request pays at most what your stake was worth when you asked, fees that waited then included. To keep the gain, press **Keep staking** and ask again later.
- A request does not run out. Someone who has waited can leave at any moment, also just before a loss they see coming. That loss then falls on those who stayed.

**A late staker can take a part of fees that wait.** Fees collect in the market until someone sends them on, and anyone can do that. Whoever is in the fund at that moment gets a part. So someone can stake while fees wait, send them on, ask back at once, and leave after the waiting time with a part of fees that built up before they came. A loss during that wait would hit them too. While the market runs, that amount is also the most a waiting request pays: later fees above it stay for the others.

**A nearly emptied fund may refuse deposits.** After a near total loss the app may say it cannot take your amount. Such a fund can also earn nothing until much more money is in it.
