# Risk disclosures (Lean beta)

**Read this first.** This software runs on Solana devnet with test money only. Nothing here is deployed on mainnet. Test funds have no real value, and devnet markets or balances can be reset without notice. Core is labelled research software with no independent production audit claimed (`percolator-lean` PR 73 `README.md`). All companion programs were rewritten for the new engine (`percolator-lean` PR 74), and in `percolator-launch` PR 4127 every rewritten add-on is marked `"security review not passed yet"` pending council review. Never put in money you cannot afford to lose.

Labels used below:
* **PROVEN:** kernel-checked theorem in Lean 4 (subject to the TCB and assumptions in `AUDIT.md`).
* **TESTED:** measured in local simulator or devnet runs, not proved for all traces.
* **ASSUMED:** taken from code reads, runtime assumptions, or third-party behaviour.

## 1. Core engine (`percolator-lean` PR 73, `516acf04`)

1. **Research software, no external audit.** No independent production audit is claimed.
2. **TCB and runtime assumptions (ASSUMED).** Proofs rely on Lean's kernel (3 standard axioms), `lean-svm` as the runtime model, the sBPF compiler, Agave's loader and JIT, that deployed bytes match compiled ELFs, and that upgrade authorities are burned (`AUDIT.md`).
3. **Read bounds not certified (NOT PROVEN).** No deployed program has a SIMD-0460 read-bounds certificate (`TestMatcher` only); in the model an out-of-bounds read returns 0 while on Solana it fails (`AUDIT.md`).
4. **Upgrade authorities.** On devnet, Core and companion programs remain upgradeable by project keys with no multisig or timelock in place. Whoever holds an upgrade authority can change program rules or move program-controlled funds.
5. **Unpaid gains count 0 (`credit` is 0).** A gain is paid at once only if the market is active and its realized pool (plus lendable insurance, which is 0 on launcher markets) covers all gains owed. Otherwise it stays unpaid, counts 0 towards opening new positions, and cannot be withdrawn (`Headline.lean`, `insurance-and-paid-gains.md`).
6. **Single-position takeover at three fifths.** Even when your account total plus unpaid gains in another market covers all maintenance margins, a position can still be taken over if free collateral plus its own lock and unpaid gain fall below three fifths (60%) of its maintenance margin (`Headline.lean`, `Takeover.lean`).
7. **Cross-margin and ordering.** Free collateral is shared across up to 8 positions, and older markets are paid from free collateral first. A bad market can take all of your free collateral and push a healthy position into liquidation. Locked maintenance margin on other markets is not taken (`Headline.lean`, `AUDIT.md`).
8. **Winners may not be paid in full.** Each market pays only from its own pool and buffer. If losers and the buffer run short, the market winds down and unpaid winners share what remains pro-rata (`Headline.lean`).
9. **Strangers choose refresh and takeover timing.** Anyone can refresh a portfolio, trigger a takeover, or clear a dead position when the state allows it (`AUDIT.md`).
10. **Stale other market blocks exits.** Holding a position on a second active market whose oracle is stale can hold up actions until that market is refreshed or wound down (`AUDIT.md`, `Exit.lean`).
11. **Token freeze and Token-2022.** Core refuses Token-2022 and wrapped SOL. For SPL mints with a freeze authority (USDC has one), the token issuer can freeze accounts and block transfers (`AUDIT.md`).
12. **No guarantee of honest oracles or counterparties.** Nothing promises an oracle or matcher quote is fair, that someone will take the other side of your trade, or which transactions reach a block (`AUDIT.md`, `Headline.lean`).

## 2. RiskController v9 and lagging mark (`percolator-lean` PR 74, `RELEA-006`)

13. **RELEA-006 (accepted for 27 Dec devnet, test money, BTC, ETH, and SOL only; TESTED).** RiskController prices new positions from the market's mark and does not compare against the live Pyth source. While the mark catches up (default 6 bps per crank), a trader can open in the move's direction and close later. Measured on launch terms (pool 20,000, 6 bps/crank, 10 bps fee, 20 bps spread, 1x): a 5% source move gave the trader +838.60 and cost the pool 883.48; eight 5% moves cost the pool 5,929.58; a 30% move cost the pool 5,887.89 (controls with no jump: trader lost 145.10, pool gained 105.22). A calm-week model on BTC, ETH, and SOL (17 to 23 Dec) estimated 0% to 0.6% of the pool per week at 0.8 second cranks and 4.3% to 5.0% at 60 second cranks. User tokens and mainnet require an open gate before shipping (`risk-known-limits.md`, `DECISIONS-VIEW.md`, `rw-programs-1224-r1`).
14. **Losing close at a lagging mark is not bounded by the stress pad (TESTED).** A covered close fills at the mark with no post-fill pool check, and the pool pays the gap between mark and source. Measured with 200 contracts a side and pad 40% (4,000 bps) when source fell to 50: the pool lost 10,007.99 (control: 10.00) (`risk-known-limits.md`).
15. **One open unit locks 100% of LP principal (PROVEN / TESTED).** While any holder record is open on an active market (even 0.000001 contract), `LpWithdraw` and lowering the stress pad are refused with error 1036, with no time limit. An LP cannot close a holder's position or force wind-down while cranks keep the price fresh. After wind-down, error 1029 (stress lock) and 107 (margin) still apply to remaining positions (`risk-known-limits.md`, `RiskController.lean`).
16. **Closes can still fail outside the pool's risk window.** If the pool lacks capital to absorb a close, Core refuses with error 107 or 108; the app attempts split closes, or the trader must wait, trade peer to peer, or use wind-down (`rc.ts`, `risk-spec-2.11.md`).

## 3. Funding (`percolator-lean` PR 64, PR 66, PR 74)

17. **Self-fills can move the premium (TESTED).** Any fee-paying fill moves the funding premium up to one quarter of the way to its price (capped at `maxMoveBps`). On thin open interest, setting the initial premium costs very little. Keeping the funding cap low (5 bps per 8 hours default) limits the impact (`funding-known-limits.md`).
18. **Premium decay and crank timing.** With `decaySlots` above 0, rounding and long gaps fade the premium differently depending on crank spacing; with `decaySlots` 0, crank timing does not fade it, though a set premium stays until traded against (`funding-known-limits.md`).
19. **Full-gap charge at the crank.** Whoever holds a position when a crank lands pays or receives for the whole elapsed gap since the last update, plus any funding carried by FeedRelay (up to about 1,200 slots of cap funding at `maxStaleness` 1,500) (`funding-known-limits.md`).
20. **Large source jumps crowd out funding (TESTED).** Price movement and funding share one per-update step (`maxMoveBps`, halved on back-to-back slots except at `maxMoveBps` 1). When the source jumps past the largest step, that update pays 0 funding (`funding-known-limits.md`).
21. **Very low prices and rounding.** Core rounds each funding charge down to `1/10,000` of a price unit; FeedRelay carries remainders up to its carry cap, after which excess is lost (`percolator-lean` PR 66, `funding-known-limits.md`). Settlement rounding can cost each side up to 1 price unit (`$0.000001`), which stays in the pool.
22. **Funding lost after uneven bankruptcy cuts (TESTED).** On the deployed FeedRelay (`74c50cd7`), when bankruptcy cuts sides unevenly and the price moves in the same crank, some funding is lost: 0 with no cut, up to 0.09% on SOL at 1.9:1, up to 0.93% at 10:1, up to 24% at 100:1, and up to 50% at 1,000:1 (BTC stays at or below 0.08% across those ratios). A fixed relay (`75479c47`) exists and is not yet deployed (`funding-known-limits.md`, `rw-programs-1224-r1`).

## 4. Launcher v11 (`percolator-lean` PR 74)

23. **Devnet only and upgradeable.** Launcher is not deployed on mainnet and its devnet upgrade authority can replace the binary (`launcher-known-limits.md`).
24. **`Distribute` splits all of `rewardAccrued`.** On a resolved market with no unpaid gains left, pool dust and leftover insurance also flow into `rewardAccrued` and split across protocol, buffer, and creator (no LP share or `BindVault`). Floor division gives small remainders to the creator. If the market is neither ACTIVE nor WINDDOWN, the buffer share goes to the protocol owner (`launcher-known-limits.md`).
25. **Verified is point-in-time and protocol owner holds keys.** `Activate` checks feed registration, freshness, confidence, and identity at one moment; `Unverify` and `UnverifyMark` are permissionless. The protocol owner controls feed registration, retirement, and the FeedRelay halt switch (`launcher-known-limits.md`).
26. **Model-level theorems and stale mutation table.** Launcher theorems cover models while handlers are tested in `e2e/litesvm/launcher.ts`; the older `ci/launcher-mutants.tsv` does not cover the rewritten Launcher (`launcher-known-limits.md`).

## 5. BufferTranche v8 (`percolator-lean` PR 74)

27. **Not insurance.** Junior-first is ledger accounting only; charged losses beyond the creator's junior hit senior stakers pro-rata (`btranche-known-limits.md`).
28. **Delayed exits, caps, and missed windows.** Exits wait `exitDelay` (at least 20 slots) and must complete within `exitWindow` or expire (1080). Payouts are capped at the lower of live share and request-time cap, minus rounding strictly below 1 InsuranceModule share plus 1 atom. Stakers who exit before a visible loss is charged escape their share while remaining stakers carry it (`btranche-known-limits.md`).
29. **Zero-payout completion burns shares.** On chain, completing an exit whose payout is 0 burns shares and pays 0 (1 atom rounding to 0 is refused with 1077). The app client blocks building a 0-payout completion from its read, though a later loss can still land first (`btranche-known-limits.md`).
30. **Deposit pricing and refusals.** Deposits price at charged losses only, refuse more than 1 bp loss (1090), cost 1,000 dead-share atoms on re-seed, and refuse in wiped/deficit/low-junior/wind-down states (1075, 1081, 1069, 1085, 1086, 101) (`btranche-known-limits.md`).
31. **Creator junior lock, freeze authority, and upgrade trust.** Creator junior locks while real stakers and any open position exist (1088). Token freeze authorities and BufferTranche/InsuranceModule/Core upgrade authorities bypass junior-first protection (`btranche-known-limits.md`).
32. **Upgrading does not fix a polluted tranche (TESTED).** A tranche polluted before upgrading keeps an inflated `jclaim`, diverting gains back to junior (measured senior exit 49.998999 instead of 72.498549). The 3 live devnet tranches were checked clean at 16:01 on 24 Dec 2026 (`btranche-known-limits.md`, `rw-programs-1224-r1`).
33. **Test coverage limits.** On-chain BufferTranche suites run locally on simnet rather than in CI; the 64-bit deposit price guard is tested, not proved (`btranche-known-limits.md`).

## 6. PositionCustody (`percolator-lean` PR 74)

34. **No recovery, frozen NFT, no in-app sale.** Whoever holds the NFT controls the account and funds. Plain SPL transfers are refused because the account is frozen; use custody Transfer. Selling position NFTs is not in this app build (`custody-known-limits.md`, `PositionNftPanel.tsx`).
35. **Trailing accounts, close griefing, and mint rent.** Withdraw and Trade accept up to 8 trailing accounts. A 1-unit deposit before Close forces a retry (griefing can delay close and rent refund). Classic SPL mint rent (about 0.00146 SOL) is not reclaimed on close (`custody-known-limits.md`).
36. **Upgradeable on devnet.** PositionCustody is upgradeable by a single wallet key on devnet with no multisig or timelock (`custody-known-limits.md`).

## 7. Excluded products and app limits (`percolator-launch` PR 4127)

37. **Not offered on 27 Dec launch:** LongTailVault (security review not accepted), user-token PushFeed markets (BTC, ETH, and SOL only; PushFeed has its own known limits in `pushfeed-known-limits.md` when later enabled), EarnTranche (removed), and the separate Stake page (redirects to `/earn`).
38. **Site, charts, indexer, and public RPC.** The website, charts, and indexer can be slow, stale, or down; on-chain program state is what counts. Trade history requires the indexer. Free devnet RPCs rate-limit requests (HTTP 429); see [troubleshooting.md](troubleshooting.md).
