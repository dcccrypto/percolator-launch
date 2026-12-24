# Liquidity provider (LP) guide (Lean beta)

**Devnet only, test money only.** The Lean beta runs on Solana devnet with test USDC that has no real value. Nothing here is deployed on mainnet. Read [risk-disclosures.md](risk-disclosures.md) before you deposit.

An LP puts test USDC where it can lose money so traders have a counterparty, and earns spread or buffer yield for that risk.

## 1. Products in the 27 Dec launch

| Product | Who can use it | What your money backs |
|---|---|---|
| **Market liquidity (RiskController v9)** | The market creator at launch (and refill on `/my-markets`) | Trades in one market. Traders' profits are your losses. |
| **Market buffers (BufferTranche v8 on `/earn`)** | Anyone, after the creator makes the first deposit | The market's loss buffer for losses Core charges to it. Creator junior loses first. |
| **LongTailVault** | **Not offered** | Security review not accepted; no flow in the app. |

**Removed with the rewritten programs:** EarnTranche (two-class Earn vault), the separate `/stake` page (now redirects to `/earn`), settlement accounts, and the shared LP vault (`BindVault`).

## 2. Market liquidity (RiskController v9)

### Putting liquidity in and taking it out

* **At launch.** The creator deposits initial liquidity (default 1,000 USDC, minimum 1 USDC) in the same transaction that initializes the risk controller. Because the controller address is derived from the market and creator, the chain refuses a second initialization, so the first deposit cannot be taken twice.
* **Refilling.** If an existing market is emptied of liquidity, the creator can add liquidity from `/my-markets`.
* **Withdrawing.** Only the market's liquidity-withdrawal authority (the creator by default; zero address is refused) can withdraw, and funds go to that wallet's USDC account. On `/my-markets`, every press simulates the exact transaction first and shows either the arriving USDC or the plain refusal before asking your wallet to sign.

### What you earn and what you can lose

* **Spread.** You earn the spread on opening fills (at least twice the market's trading fee; default 0.2% or 20 bps on a 10 bps fee), plus any busy-market utilization fee.
* **Trading fee.** Every opening fill charges the LP the trading fee, which goes to the market's reward account, not to the LP. The rule `2 * trade fee <= spread` protects LPs from open-and-close fee drain loops.
* **Traders' profits.** When price or funding moves against the LP's inventory, LP equity falls.
* **Lagging-mark risk on devnet (RELEA-006, accepted for BTC, ETH, and SOL only).** RiskController prices orders from the market's mark, which moves by at most `maxMoveBps` per crank (default 6 bps), and does not compare against the live Pyth source.
  * **New opens while catching up.** A trader can open in the direction the mark is still moving and close later. Measured on launch terms (pool 20,000, 6 bps per crank, 10 bps fee, 20 bps spread, 1x): a 5% source move gave the trader +838.60 and cost the pool 883.48; eight 5% moves cost the pool 5,929.58. A calm-week model on BTC, ETH, and SOL (17 to 23 Dec) estimated 0% to 0.6% of the pool per week at 0.8 second cranks and 4.3% to 5.0% at 60 second cranks. Accepted on devnet with test money for BTC, ETH, and SOL only; user tokens and mainnet require an open gate.
  * **Losing closes at a lagging mark.** A covered close fills at the mark and the pool pays the gap between mark and source. The stress pad (`padBps`, 20% to 50%) does not limit this loss. Measured at pad 40% (4,000 bps) with 200 contracts a side and source falling to 50: the pool lost 10,007.99 (control without the fall: 10.00).

### The open-position LP lock (live in RiskController v9)

* **Rule.** While any holder record is open on an active market, `LpWithdraw` is refused with error 1036, whatever the amount. Even 1 open unit (0.000001 contract) locks 100% of LP principal with no time limit. Lowering the stress pad is refused with 1036 the same way.
* **Why.** It stops an LP from withdrawing capital while traders still hold open positions that rely on the pool.
* **How it lifts:**
  1. Every holder closes their position.
  2. Anyone calls `SyncRec` on a stale record whose position was closed, liquidated, or moved elsewhere.
  3. The market leaves ACTIVE (wind-down, resolved, or closed). Error 1036 no longer applies then, though Core's margin check (107) and the stress lock (1029) still hold back capital needed for remaining positions. An LP cannot trigger wind-down while cranks keep the price fresh within `maxStaleness`.

## 3. Market buffers (BufferTranche v8 on `/earn`)

A market buffer absorbs losses that Core charges to the buffer when a bankrupt trader cannot pay. BufferTranche splits the buffer into the creator's **junior** share and stakers' **senior** shares.

* **Not insurance.** Junior-first is Core's ledger accounting order for losses charged to the buffer. Any charged loss larger than the creator's junior is shared pro-rata by senior stakers, and you can lose all of what you deposit.
* **Who deposits first.** The creator deposits first. After that, anyone can deposit as a senior staker on `/earn` for verified buffers belonging to this deployment.
* **Uncharged losses and deposit guard.** Deposits are priced at losses Core has already charged, not visible uncharged shortfalls. A non-reseed deposit is refused with error 1090 if minted shares would be worth more than 1 bp (0.01%) less than the amount credited. A re-seed costs 1,000 atoms of dead shares. Deposits are also refused in wiped (1075), deficit (1081), low-junior (1069, 1085), pending-release (1086), or wound-down (101) states.
* **Withdrawals.** Request an exit, wait `exitDelay` slots (at least 20 slots), and complete inside `exitWindow` slots. If you miss the window (error 1080), you keep your shares and must request again with a full delay. Payout is capped at the lower of your live share value and the cap recorded at request time, minus payout rounding (strictly below 1 InsuranceModule share plus 1 atom). You remain exposed to charged losses while waiting.
* **Zero-payout completions.** On chain, completing a ticket whose payout rounds to 0 burns the shares and pays 0 (while a payout of at least 1 atom that rounds to 0 after pool rounding is refused with error 1077). The app client refuses to build a completion that would pay 0 based on its chain read, though a loss landing after the read can still change it. Cancel or let the ticket expire to keep shares.
* **Creator junior lock.** While real stakers hold shares and any position is open with a fresh oracle, the creator cannot withdraw junior capital (error 1088); release requires notice unless the market is final.
* **Direct stakers, token freeze, and upgrades.** Others can stake directly in the underlying pool and leave instantly; their stake does not protect you. On tokens with a freeze authority (USDC has one), issuer actions bypass the junior-first order. Whoever holds the BufferTranche upgrade authority can replace the program and move tranche funds.

## 4. Before you deposit

1. Confirm you are on Solana devnet with test money.
2. Check the add-on security review notice on `/earn` and `/earn/risk` (add-ons rewritten for the new engine show `"security review not passed yet"` until council passes finish).
3. Know your exit rules: RiskController liquidity locks while any position is open; BufferTranche exits require a delay and completion window.
