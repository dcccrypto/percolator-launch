# Liquidity provider (LP) guide (Lean beta)

> **Status.** Devnet beta. Nothing here is on mainnet. Read [risk-disclosures.md](risk-disclosures.md) first. Rules marked **(option B)** belong to percolator-lean PR #31 (not merged); devnet still runs the earlier RiskController build (v8c). See [README.md](README.md#status-of-option-b).

An LP puts money where it can be lost so that traders have someone to trade against, and earns fees and spread for that risk. **Your LP money can go down. In some designs it can be locked for as long as anyone holds an open position.** The sections below say exactly when.

Terms:
- **LP / liquidity provider**: the party on the other side of trades in a market.
- **RiskController (RC)**: the program that sets prices (spread), leverage and the LP's safety lock for a market.
- **Stress lock**: the amount of the LP's own money that must stay in the market to cover a stressed move (20% by default). A withdrawal cannot take the LP below it.
- **Atom**: the smallest USDC unit (1 USDC = 1,000,000 atoms).

## 1. Which kind of LP am I?

| Product | Who it is for | What your money backs |
|---|---|---|
| **Market liquidity (RiskController LP)** | The market's creator, at enable-trading | Trades in one market. Traders' profit is your loss. |
| **BufferTranche** (market buffer) | Anyone, after the creator has made the first deposit | The market's loss buffer: it pays losses that Core charges to the buffer. The creator's own share loses first. |
| **EarnTranche** (Earn vault) | Anyone | A pooled vault with two share classes: lower-risk and higher-risk. |
| **StakeBuffer** (stake) | Anyone | Toly's InsuranceModule buffer pool, unmodified. |
| **LongTailVault** | **Not offered in the beta** | See section 6. |

## 2. Market liquidity (RiskController)

**Putting liquidity in.** When a creator enables trading on a market, the app asks for a liquidity amount (default 1,000 USDC) from the creator's wallet and puts it into the market's LP account, which the RC program owns. Two small settlement accounts take 5 USDC each. In this beta the app has no separate "add liquidity" button for other people on this kind of market; outside capital goes in through the products in sections 3 to 5. (If you find one, treat this line as out of date and report it.)

**Taking it out.** Withdrawal is signed by the market's *liquidity-withdrawal authority*. By default that is the creator's wallet; a market with no such authority is refused at setup because the money could never come out. A withdrawal is refused (code 1029) if it would leave your equity below the stress lock.

**What you gain and lose.**
- Gain: the *spread* on every trade (you sell a little above and buy a little below the mark).
- Lose: traders' profits. When the mark or funding moves against the side you hold, your equity falls.
- Lose: the *trade fee*. Every open charges the LP the fee, and 100% of it goes to the market's reward account, not to you. The spread is what pays you back.
- **The fee rule (option B).** The spread must be at least twice the trade fee (`2 × fee ≤ spread`). This is checked when trading is enabled and when dials change. At that ratio every open-and-close cycle nets the LP zero or more. The shipped setting is fee 10 bps, spread 20 bps, which meets it exactly. Without the rule a creator could move LP money to the fee recipient through open-and-close loops; on a test market with a deliberately bad setting (fee 0.5%, spread 0), an LP lost 22.50 of 2,000 USDC in 3 loops that way.
- Stress size: set between 20% and 50% (default 20%); it cannot be set lower than 20%.
- Leverage cap: the stress lock limits the LP's own leverage to about 3.83× at the default 20% stress, 5% initial margin and 0.1% fee. A bigger liquidity multiple ("lambda") setting adds no capacity beyond that.

### The option-B lock, explained simply

**The rule (option B; not on devnet today).** While *any* position held through this market is open, *none* of the LP's principal can be withdrawn. Not a fraction, all of it. Your withdrawal is refused with code 1036 ("records open"). The stress dial cannot be lowered either, because that would shrink the safety band holders were promised.

**Why.** Before this rule, an LP could withdraw step by step as the price fell, then a trader who wanted to close at a higher price found the LP too thin to take the other side, and the close was refused (107). In one test, withdrawals at six lower marks took 1,369.33 of 2,006 USDC out, and a holder's close at 119 was then refused. Option B removes the cause shown here: no LP withdrawal is possible while a holder is inside (market losses and the trade fee still reduce the LP). Whether a close lands still depends on the risk window (below); LPs pay with liquidity for that.

**What it costs you (measured on a test market).**
- *Any* open position locks 100%. One atom (the smallest unit) is enough.
- Standard book, Alice long / Bob short 20 units, LP 20,006 USDC: before option B, the live lock held 1,522.40 (7.6%) and a model said 18,483.59 could leave; with option B all 20,006 is held until the pair closes. (A landed withdrawal on the earlier build took 15,438.79 of that book at mark 300.)
- One small holder, LP 2,000 USDC: the earlier build's model allowed 1,998.99 (99.94%) out; with option B you get 0 until she closes. After she closes, full exit lands.
- The lock has no time limit. Someone who wants to lock you pays one open and close of 1 atom (2 atoms of USDC) plus 1,447,680 lamports (about 0.0014 SOL) of rent for the position record that no instruction reclaims. They keep you locked as long as they keep that atom open, which also keeps margin tied up for them.
- **This affects every LP on a RiskController market, not only the creator.**

**How the lock lifts (exactly these ways).**
1. Every position record closes (a holder closes, or anyone runs `SyncRec` on a stale record whose position was moved or liquidated).
2. The market goes into wind-down (stale price), is resolved, or is retired. The old limits still apply in wind-down (your stress lock and Core's margin), so you do not get everything out just because wind-down started. *Whether the beta keeps this wind-down release is an open product question; see README.*
3. The market is already closed.
Receiver withdrawals (the two small settlement accounts) are not covered by the lock and keep their own rules.

**Trader exits are not promised without limits.** (The spec also notes that if a holder's position and the pool's differ by one atom, the close may first need a top-up from the holder's wallet (its size is set on chain and no bound is proved).) The spec promises "While the pool is inside its risk window and your own position is solvent, you can close your whole position with no deposit from anyone". Outside that window a close can be refused (107), and the trader may have to wait, trade peer to peer, or use wind-down. For you that means a lock-in can coincide with a trader stuck. The window depends on other holders' hand-offs and pending LP gains and is not a state of the pool.

Sources: [risk spec §2.11 (option B)](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/risk-spec-2.11.md#L117-L166), [rc-option-b RESULT](https://github.com/dcccrypto/percolator-lean/pull/31).

## 3. BufferTranche (a market's loss buffer)

A market has a *buffer*: money that absorbs losses Core charges to the market when a bankrupt position cannot pay. BufferTranche splits it into a creator's **junior** part and stakers' **senior** part.

- **Who goes in.** The creator makes the first deposit (the app does not allow a first deposit by anyone else). Then anyone can deposit as a staker (senior).
- **Loss order.** In the ledger, a loss Core charges to the buffer comes out of the creator's junior first, down to zero, and only then out of seniors. This is Core's accounting and **nothing wider**: it is not a promise that no staker loses anything, and it is not protection against token-issuer powers (below).
- **Getting out.** Request an exit; wait the exit delay (at least 20 slots, set per buffer); complete inside the exit window or the ticket expires and you start again with a full delay. You are paid the *lower* of your live share and your share at the time of the request. While waiting you stay exposed to charged losses.
- **Direct stakers on the same pool.** Others can stake directly in the same pool and can leave instantly. Their stake is never counted as protection and they can leave just before a loss, which raises your share of it by up to their own share.
- **Creator junior lock.** While there are real stakers and the market has an open position, the creator cannot take their junior out (refused 1088). One open position plus a fresh price can hold it for the market's life. Release has a notice period.
- **Deposit price guard.** A later deposit is refused (1090) if its shares are worth under 99.99% of what you paid. The first deposit is not guarded.
- **Gains.** Stakers get a set share of gains after deficits are restored. The share can be 0.

**What can go wrong for a staker (listed in the design record).**
- A loss larger than the creator's junior is shared pro-rata among stakers present when Core charges it. A staker who exits *after* a loss is visible but *before* Core charges it escapes their share of the excess; the stakers who stay carry it. Test example: stakers A 50 + B 50, junior 20, loss 60: A leaves and gets 50 (fair 30); B keeps 10 (fair 30). The last stakers to stay can lose everything.
- Core cannot decide, from on-chain data alone, whether an uncharged shortfall exists in an active market with many open legs, so deposits and exits are priced at the loss Core has already *charged*, not at a loss that is merely visible.
- On a market whose collateral token has a freeze authority (USDC does), the issuer can move or burn tokens in the dex vault or in your account. A move or burn out of the vault is a loss that does not pass through the junior; the shortfall lands on whoever withdraws last.
- A payout can be smaller than the ledger debit by up to one pool share's value (rounding).
- Whoever holds the BufferTranche program's upgrade authority can sign for the tranche and withdraw its receipt's shares; the junior-first rule does not apply to that.
- Exits can be refused for reasons such as a dust payout (1077) or a frozen account.

The app lists a buffer only if it matches this deployment ("Verified"). Buffers of other deployments are hidden behind a toggle and nothing can be done with them. Status: **beta accepted** (not a formal plain pass; a third review round is blocked).

Sources: [design record](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/docs/btranche-design.md), [BufferTranche.lean](https://github.com/dcccrypto/percolator-lean/blob/00cc9e17/companions/Companions/BufferTranche.lean).

## 4. EarnTranche (Earn vault)

A pooled vault over Toly's PercolatorVault with two share classes that you can hold as ordinary tokens.

- **Lower-risk shares (senior):** value is the smaller of the vault's value and a fixed claim. They lose value only after the higher-risk shares are used up, and recovery restores them first.
- **Higher-risk shares (junior):** the rest of the vault's value. They take losses first and receive the remainder.
- **Gains.** When the vault's value passes its previous recorded best, lower-risk shares get a set share of the gain above it. Deposits and withdrawals do not count as gains.
- **Cover check.** The higher-risk class must keep a minimum value relative to the lower-risk claim; a step that would break it is refused (1007), and a withdrawal batch may launch only in part to keep it.
- **Getting out.** Withdrawals are set aside when you ask, paid in batches that start only in fixed windows of slots, and collectable about the vault's *withdraw delay* after a batch starts. You are paid the lower of the live value and the value of your shares when the batch was set up (a snapshot). A stranger can complete your ticket in full only when the vault pays its snapshot cap; otherwise you sign.
- **Deposits** are refused while a batch is open and its unlock is within the vault's lockup of now (1100).
- **Limits.** Settlement by others of a matured batch is ASSUMED from the upstream source (the test setup reproduces it; there was no real upstream run). The vault's own exit gate can still refuse a payment and is not covered by the proofs. One follow-up is open: the client's minimum-shares default should come from a live quote (a griefing issue only).
- Status: **formal PASS** (8.0, 3 of 3 reviewers would ship, low notes only).

## 5. Stake (StakeBuffer)

Staking uses Toly's InsuranceModule buffer pool on the market's pool account; this repo has no on-chain staking program of its own and does not re-prove it. The app's current text says: "Staked funds can be lost if a market's losses use up the creator's stake, bonds and Earn deposits." The app has older stake text on some pages that says your stake covers losses first and mentions an admin flush into the insurance fund; the newer text replaces it. Whether a stake product is in scope for the beta is not settled in the sources read here.

## 6. LongTailVault: not in the beta

LongTailVault lets a creator's junior and outside seniors share an LP account. Its security review was not accepted (FAIL 6.0, one veto), and the app does not offer it ("Its security review has not been accepted, so this app does not offer it."). Its own spec says the first version is creator-only, with a full lock while holder records are open, and lists items that must be closed before any outside money is allowed.

## 7. Before you put money in

1. Check the cluster badge: test funds or real funds.
2. Check the market's review line in the app ("reviewed, not a plain pass, accepted for the beta" means a text-only acceptance, not an external audit).
3. Know your exit: market LP = locked while any position is open (option B; on today's devnet build only the stress lock applies); BufferTranche = delay plus window; Earn = batches with a delay.
4. Never put in money you cannot lose. The code is not audited for production use.
