# app/vendor

`percolator-lean-0.1.0-alpha.0-2800690.tgz` (the package inside says version 0.1.0-beta.0; the file keeps the alpha.0 name used by the pack script and the lockfile pins version 0.1.0-beta.0) = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk `main` @ `2800690` (#949). Built with `tsc -p tsconfig.build.json` of a `git archive 2800690 lean` tree, then `pnpm pack` (a temp copy; script: leanmig/lanes/lean-ship/bin/pack-sdk.sh).
sha256 `527c667968aea5c6364f9cbb77dd8aece2b303019855b278a582612e9b34ee57`.

Changes against the previous vendored 7c540a5: #944 recaptured companion golden fixtures; #945 `planEarnDeposit` quotes a default `minSharesOut`; #946 publish metadata; #948 (audit B-1) `classifyRiskCfgs`/`surveyRiskCfgs` take `trusted` (the manifest's `risk.cfgs`): a cfg of a market with no launcher record is selectable only when the deployment lists it (status `untrusted` otherwise); #947 (audit A-1) `closePosition` sends the leg's effective close cap (new export `legCloseCapU64`) and routes a close as `TRADE_MODE.CLOSE` while ADL is active against the AMM's opposite leg; #949 (audit A-2) `vaultDeposit`/`poolDeposit`/`poolWithdraw` derive a default slippage floor (100 bps; `0n` = none).

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
