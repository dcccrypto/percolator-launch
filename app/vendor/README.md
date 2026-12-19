# app/vendor

`percolator-lean-0.1.0-alpha.0-c950676.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk `main` @ `c950676` (squash of PR #930, tree identical to the reviewed `feat/lean-sdk` fdb97d5 = #939 merged: companion clients at percolator-lean int/lean-1217 `6d01bec8`, RiskController v8c `initRisk` takes the Launcher MarketRecord, BufferTranche v7 error band 1060-1090). Built with `tsc -p tsconfig.build.json` of a `git archive` of that tree, then `pnpm pack` (a temp copy; script: leanmig/lanes/lean-ship/bin/pack-sdk.sh).
sha256 `713b0c895068aa6b59bc3c2eb70c3002117fe0856c8e32c58cd3ed5653cb30b9`.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
