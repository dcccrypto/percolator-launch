# app/vendor

`percolator-lean-0.1.0-alpha.0-55f7e22.tgz` (the package inside says version 0.1.0-beta.0; the file keeps the alpha.0 name used by the pack script) = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk branch `lean/earn-v10` @ `55f7e22` (percolator-sdk#958). Built with `tsc -p tsconfig.build.json` of a `git archive 55f7e22 lean` tree, then `pnpm pack`.
sha256 `75758bf83b165452793733353ffac9a306ce54797a8fc8ce8f47a91b38c5db12`.

Changes against f74ca7a: EarnTranche v10 (`portfolio-v1`, vault without a withdraw delay): no batches (`TrancheView.direct`, status `set-aside`, `TicketRow.direct`), deposits only at the start of a round, a short settled batch final after a week, error 1117.

Earlier, f74ca7a against 97809b3: a batch settled by someone else (vault op 9) shows what has arrived and what is owed, and is collected with a minimum (`planCollectSettled`, `planSweep`); `TicketRow.cancelable` / `returning`; a withdrawal is closable for nothing only where the program allows it.

Earlier, 97809b3 against 4de9f5f: EarnTranche v8 (error 1116; under `portfolio-v1` a vault with a withdraw delay takes no deposit; `planCompleteExit` takes a minimum payout and a part; uncollected withdrawals: status `next-batch`, `planMaterialize`).

Earlier, 4de9f5f against 2800690: speaks both today's devnet programs and the upgraded Core (vault 304/320 B, RewardCfg 400/408 B, 17-byte insurance Deposit, vault op 9, insurance op 6, new errors and events, `coreRules`, program sets).

Earlier, 2800690 against 7c540a5: #944 recaptured companion golden fixtures; #945 `planEarnDeposit` quotes a default `minSharesOut`; #946 publish metadata; #948 (audit B-1) `classifyRiskCfgs`/`surveyRiskCfgs` take `trusted` (the manifest's `risk.cfgs`): a cfg of a market with no launcher record is selectable only when the deployment lists it (status `untrusted` otherwise); #947 (audit A-1) `closePosition` sends the leg's effective close cap (new export `legCloseCapU64`) and routes a close as `TRADE_MODE.CLOSE` while ADL is active against the AMM's opposite leg; #949 (audit A-2) `vaultDeposit`/`poolDeposit`/`poolWithdraw` derive a default slippage floor (100 bps; `0n` = none).

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
