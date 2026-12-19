# app/vendor

`percolator-lean-0.1.0-alpha.0-7c540a5.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk `main` @ `7c540a5` (#943, on top of c950676 = #930 / #939: companion clients at percolator-lean int/lean-1217 `6d01bec8`, RiskController v8c `initRisk` takes the Launcher MarketRecord, BufferTranche v7 error band 1060-1090). Built with `tsc -p tsconfig.build.json` of a `git archive 7c540a5 lean` tree, then `pnpm pack` (a temp copy; script: leanmig/lanes/lean-ship/bin/pack-sdk.sh).
sha256 `e3d8d604d94682a5c4e2a91a4a940c83346b3e52aca65ee71d2eecacdf858995`.

Changes against the previous vendored c950676 (sha256 `713b0c89...`): `planMintNft` puts the portfolio `createAccount` in transaction 2 (`MintNftPlan.prepare.signers` = rec, nftMint, token; `open.signers` = rec, portfolio; the app signs each transaction with its own set and adds the deposit to transaction 2, size-checked in `__tests__/engine/addons/position-nft.test.tsx`); `surveyRiskCfgs` takes a deployment (the app does not call it); new `./node` export (not used by the app).

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
