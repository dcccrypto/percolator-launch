# lib/engine: the engine adapter boundary (Rust rollback / Lean)

Status: DRAFT, O-LEAN-MIGRATE L3-app. Local validator: adapter journey + UI journey green (13 tests). Devnet (lean-devnet's fresh deployment): adapter journey 7/7 once; the UI journey is unstable on the free public RPC (429, lagging owner scans) and was not re-verified after the account-hint fix.

## What this is

| file | role |
|---|---|
| `types.ts` | `EngineAdapter` (reads + unsigned plans), view types, `EngineCapabilities`. Imports no engine package. |
| `config.ts` | the switch: `NEXT_PUBLIC_PERCOLATOR_ENGINE=lean` selects Lean; unset / empty / anything else = `rust` (rollback). `NEXT_PUBLIC_LEAN_DEPLOYMENT` (inline JSON) or `NEXT_PUBLIC_LEAN_DEPLOYMENT_URL` = the public-keys-only manifest of the Lean deployment; `NEXT_PUBLIC_LEAN_RPC_URL` = its RPC. |
| `rust.ts` | `RustLegacyAdapter`: implements nothing on purpose. On the rust engine the existing slab hooks and pages run exactly as before this change. Any flow mounted on it throws `EngineUnsupportedError`. |
| `lean.ts` | `LeanAdapter` over `@percolator/lean` (the SDK lane's package: vendored percolator-cli `src/lean` encoders and parsers; this app adds no encoder and no account parser). Maps Portfolio / Market / PercolatorVault onto the neutral view types; PnL and notional come from upstream `unsettledPnl` / `legEffQty` / `legNotional`. |
| `loader.ts` | builds the adapter; the only module that imports `@percolator/lean` (dynamic), so the rust build path never loads it. |
| `flows.ts` | engine-agnostic flows: `depositFlow` (account creation + deposit in ONE transaction), `openFlow` / `closeFlow` (fill loops: the OracleAmm clamps each fill), `withdrawFlow` (settles closed legs first), `closeAccountFlow`, LP vault flows. |
| `send.ts` | `sendPlan` (through the app's `sendTx`, so Privy / Lighthouse / blockhash handling is inherited) and `sendWithRetry` (re-plans on the adapter's transient refusals 106 / 122 / 126; decodes refusals by the program that raised them). |
| `../../hooks/lean/useLeanEngine.ts`, `../../components/lean/LeanJourney.tsx`, `../../app/lean/page.tsx` | the UI: `/lean` is a 404 unless the build selects Lean. |

Rollback = unset `NEXT_PUBLIC_PERCOLATOR_ENGINE`. No existing file's behaviour changed; `/lean` and the Lean code are only reachable when the switch is `lean`.

## Flow mapping: what each app flow uses today and its Lean equivalent

Today = Rust wrapper (branch feat/v22-app 48c1974f0; tags from `@percolatorct/sdk` 8.0.0 `IX_TAG`, scout notes in the lane dir; rows marked UNVERIFIED were not traced to the encoder body). Lean ops = deployed Core d8dee78 (`@percolator/lean` `CORE_OPS`). Status column = this PR.

| flow | today: hook file:line, wrapper tag, accounts | Lean equivalent | status here |
|---|---|---|---|
| Market list / discovery | `hooks/useMarketDiscovery.ts:42` (program directory, static bundle); `SlabProvider.tsx:333,470,472` parse slab (`parseWrapperConfigV17`, `parseEngine`, `parseAllAccounts`) | **Indexer read** later; today **client read**: Dex manifest -> Market accounts (`LeanClient.getMarkets`, `getMultipleAccounts`). Discovery by Dex pubkey, not `getProgramAccounts` over a wrapper | DONE (`LeanAdapter.getMarkets`, `/lean` markets table) |
| Market stats (mark, OI) | `SlabProvider`, `useAllMarketStats`, api routes `markets`, `stats` | Market account fields (mark, oiLong/Short, staleness, im/mm, fee) | DONE for mark / OI / status; the 12 chain-reading API routes are NOT ported (`app/api/*` stay on slabs) |
| Create trading account | `useInitUser.ts:107-114`, `useDeposit.ts:217-224,295-305` (wrapper tag 1 InitUser; `ACCOUNTS_INIT_USER`) | **Core op 5 InitPortfolio** + `SystemProgram.createAccount` (976 B, fresh keypair signs) | DONE; created in the same tx as the first deposit (one prompt) |
| Deposit | `useDeposit.ts:244-254,322-332` (tag 3, `ACCOUNTS_DEPOSIT_COLLATERAL`) | **Core op 6 DepositCollateral** | DONE |
| Withdraw | `useWithdraw.ts:389-427` (tag 4; crank first, `:404-407`) | **Core op 7 WithdrawCollateral** with a **RefreshLeg (op 10)** for every open leg in the same tx (`withLegRefresh`); closed-leg PnL is booked first (`realizeFlatLegs`) | DONE |
| Crank / refresh before trade | `useTrade.ts:668-680,716-725` (tag 5 PermissionlessCrank + oracle account) | **Core op 10 RefreshLeg** per leg (in the trade bundle); the oracle itself is pushed by the adapter-program keeper (lean-keeper lane), not by the user | DONE inside the bundles |
| Open position | `useTrade.ts:622` -> `lib/trade-ix.ts:96` (tag 10 TradeCpi; `ACCOUNTS_TRADE_CPI`; LP found by `getProgramAccounts`) | **Core op 23 TradeWithMatcher** (NETTED) against the **OracleAmm matcher** (Toly companion), LP portfolio read from the ctx; one fill per tx, clamped by `maxFillQty` -> loop | DONE (`openFlow`) |
| Close position | `useClosePosition.ts:562` (crank + tag 44 RebalanceReduce; non-ADL route UNVERIFIED) | **Core op 23** in the opposite direction for the leg's raw basis (several fills), then op 10/17 to book the closed leg | DONE (`closeFlow`) |
| Position + PnL display | `usePortfolio.ts:830-873` (`parseAllAccounts`, owner scan `:715-736`); `lib/v22/layout.ts:203` | Portfolio (976 B, 8 legs) + Market K: `unsettledPnl` (upstream), `legNotional`; owner scan by memcmp (`findPortfolios`) | DONE; equity = capital + locked margin + booked PnL + unsettled PnL (derived from `bundle.ts` comments, ASSUMED; checked against what the close pays in the journey test, within fees) |
| Close trading account | `useCloseTradingAccount.ts:51` (tag 8 ClosePortfolio) | **Core op 19 CloseAccount** (empty portfolio) | DONE |
| Faucet / test collateral | `useDevnetFaucet.ts:398,476` (server `/api/faucet`) | unchanged (server mints the Lean test mint when the manifest's `usdc` is the faucet's mint); mint authority is the deployer on local/devnet | NOT wired (journey tests mint with the deployer key) |
| LP vault deposit (Earn) | `lib/limits/earn-ixs.ts:109-125` (tag 75 DepositToLpVault, `deriveLpBackingLedger`) | **PercolatorVault DepositVault** (Toly companion; receipt account; LIVE MARK prelude: adapter Crank + RefreshLeg of the vault's legs) | DONE (`vaultDepositFlow`) |
| LP vault withdraw | `earn-ixs.ts:260-275,173` (tag 76 RequestRedeem, tag 77 ExecuteRedemption), `useEarnExitV22.ts` | **PercolatorVault RequestWithdrawVault** then **WithdrawVault** after `withdrawDelaySlots` (lockup refusal 501 decoded as `vault.lockupActive`) | DONE |
| Earn tranches / junior | `useJuniorTranche.ts`, `earn-ixs.ts` | none in Core or Toly companions (P8 tranches); our Earn-tranche companion (lean-co-earn-tranche) | NOT started here: waits on that companion |
| Insurance / stake pools | `useStake*.ts` (stake program CPI into wrapper tags 9/41/57...) | **InsuranceModule** pools (insurance kind 0, buffer kind 1: ops 8/9/24/25 via module CPI); `LeanClient.poolDeposit/poolWithdraw` exist | adapter method NOT exposed in the UI yet; waits on stake-buffer companion decision (P7) |
| Create market | `useCreateMarket.ts` (InitMarket tag 0 via `ACCOUNTS_INIT_MARKET :2802,:2894`, SetMatcherConfig 68, InitMatcherCtx, TopUpInsurance 9, SetNftProgramId, UpdateFeeSplit, StakeBind) | **Core op 2 CreateMarket + op 22 SetPortfolioMatcher** by the deployer; user-facing creation via **our Launcher + FeeSplitter companion** (`~/leanmig/companions`, GREEN local, v2/v3 still changing) | NOT done: `capabilities.createMarket=false`; waits on a committed launcher program id + client package (the client file is uncommitted in the companions repo) |
| Close market / reclaim rent | `useCloseMarket.ts:307-334` (tag 19 Resolve, tag 13 CloseSlab), `useReclaimSlabRent.ts` | Core ops 14 StartWindDown / 16 ResolveMarket / 17 ClaimResolved are keeper ops; no admin close | OBSOLETE in the user app (keeper) |
| Position NFT mint / burn | `useMintPositionNft.ts:130`, `useBurnPositionNft.ts:186` (NFT program tags 0/1) | no owner-change op in Core; needs the NFT custody companion | NOT done: waits on lean-co-nft-custody |
| Resolved-market exit / claim | `useResolvedExit.ts`, `useResolvedClaims.ts` (tags 30, 46) | Core op 17 ClaimResolved + `realizeFlatLegs` (settled legs) | adapter books closed legs for withdraw; resolved-market UI NOT built |
| Admin / oracle / fee-split screens | `useAdminActions.ts`, `OracleAdminSection` | none (Core has no admin ops, P11) | OBSOLETE on Lean |

## Test evidence (local validator, Toly's deployed d8dee78 stack, private port)

See `__tests__/engine/`. Unit (run in CI): `units`, `config`, `flows`, `lean-adapter` (fixture-backed). Journey (needs the stack; skipped otherwise): `lean-journey.it.test.ts` (adapter + flows) and `lean-ui-journey.it.test.tsx` (the real `LeanJourney` component and hooks driven by clicks, wallet injected through `WalletApiContext`).
Run: `~/leanmig/work/lean-app-it/it-stack.sh serve pnpm vitest run __tests__/engine/lean-journey.it.test.ts __tests__/engine/lean-ui-journey.it.test.tsx --testTimeout=600000 --hookTimeout=300000` (deploys the stack on a private surfpool, starts the upstream price driver, runs, tears down).

## Add-on flows (O-LEAN-MIGRATE, STRAT-014): layered on the Lean adapter

Add-ons are NOT part of the engine-neutral `EngineAdapter` (the Rust adapter has none): they are plain modules over `AddonsContext { conn, lean: LeanAdapter, dep }` (`lib/engine/addons/context.ts`), built by `createAddonsContext` only when the Lean engine is selected AND an add-on manifest is configured (`NEXT_PUBLIC_LEAN_ADDONS` inline JSON or `NEXT_PUBLIC_LEAN_ADDONS_URL`; public keys only; shape in `addons/deployment.ts`). A missing add-on hides its panel; nothing is faked. Unset manifest = the base Lean journey exactly as before.

| add-on flow | module | on-chain program | panel |
|---|---|---|---|
| create a market (2 prompts: create+launch / ONE atomic tx with oracle init + pool + crank + activate; class 1 = real funding via FeedRelay v3 with root + rootIdx; BetaGate permit when the cfg pins a gate; resumable) + list launcher markets (strictly `findMarketRecord(...).verdict.listable`) | `addons/launcher/*` | Launcher v10 | `CreateMarketPanel`, `LauncherMarketsTable` |
| stake into a market's buffer pool (stake, request, unstake, cancel) | `addons/earn/stake.ts` | none of ours: Toly's InsuranceModule kind 1 | `StakePanel` |
| funding view (rate, regime, carry, hold) + keeper crank with read-back | `addons/views/funding.ts, rc.ts` | FeedRelay v3 | `MarketLimitsPanel` |
| leverage limits + Buy / Sell / Close position through the RiskController (receivers, reduce-only flag, risk-exit routes, PROD-022 exit text) | `addons/views/limits.ts, rc.ts` | RiskController v8 | `MarketLimitsPanel` |
| Earn vaults: discovery + pin check, class prices (one batched read), deposit, withdrawal request / cancel / start batch / collect / close batch (vaults whose PV holds open trades are shown but not operable) | `addons/earn/tranche.ts, tranche-flows.ts` over SDK `earn-flow` | EarnTranche v6f (review: lean-earn-r8 PASS) | `EarnTranchePanel` |
| Position NFTs: mint (+ first deposit), add funds, withdraw, redeem, sell (signed offer text) and buy (offer checked on the buyer's own read before signing) | `addons/custody/*` over SDK `custody-nft` | PositionCustody v7.x (review: lean-custody-r13 FAIL 7.2, 3/3 would ship, accepted for beta) | `PositionNftPanel` |

Clients: there are none in this app any more. Every companion client (Launcher v10, FeedRelay v3, RC v8 + risk-exit, BetaGate, stake ...) comes from `@percolator/lean` (tarball in `app/vendor/`, see its README; built from the SDK worktree, not edited here). The vendored clients call Buffer BigInt methods, so `next.config.ts` routes Next's Buffer polyfill to the `buffer` package (>= 6); `__tests__/engine/browser-bundle.test.ts` and `scripts/check-bundle-buffer.mjs` (run by `pnpm build`) guard it. Companion errors (900-1135) are decoded by `addons/errors.ts` over the SDK's `describeCompanionError`. Deployment: `addons/deployment.ts` reads the stack manifest (`percolator-lean-stack/1`, ~/leanmig/e2e/stack) or the older add-on shape.
Buffer deposits (BufferTranche v7, `addons/btranche/*`, `BufferTranchePanel`): list the program's tranches (480 B cfgs, magic BTCF), verify each with the SDK (`verifyTranche`: pins, Core / InsuranceModule / Launcher ids, version 7) plus this deployment's dex and quote mint, show EVERY line of the client's `trancheDisclosure` before the deposit button, quote the typed amount with `mintLines`, deposit through `stakerDeposit` (`minShares` from the live quote, never 0; the 104 B receipt is created in the same transaction by the wallet), request / cancel / complete a withdrawal. A tranche that fails verification is listed 'Not verified', no action. Creator side (init, junior) is not in the app.
LongTailVault: no flow, by decision (its review is not accepted). When the manifest lists `long_tail_vault` the page shows 'not available' (`DeferredPanel`, testid `deferred-ltv`); no SDK code was removed.
Manifest: `programs.risk_controller` is RC v8c (never `risk_controller_legacy`, the retired id that accepts a stranger's InitRisk), `programs.buffer_tranche`, `programs.long_tail_vault` (gate only).

Tests: unit `__tests__/engine/addons/*.test.ts(x)` run in CI. Journeys (`*.it.test.ts(x)`, skipped without a validator): `IT_LABEL=x IT_PORT=<even port> ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/<file>` (private surfpool, Toly's d8dee78 stack, the five pinned companion ELFs from `lean-app-it/addons-elf/SHA256SUMS`, his price driver). The old per-add-on setup helpers (Launcher v5, relay r1, RC v2) were removed with their clients; `page.it.test.tsx` reads the running stack manifest (`LEAN_STACK_MANIFEST`), the journey lane owns the validator journeys.
