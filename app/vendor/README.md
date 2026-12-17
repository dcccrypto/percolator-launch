# app/vendor

`percolator-lean-0.1.0-alpha.0-12f1211.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk branch `feat/lean-sdk` @ `12f1211` (368c202 + program-keyed companion errors, `risk-canonical`, and the app-level `custody-nft` / `earn-flow` modules for the Position NFT and Earn panels; the buyer's holder check needs no getTokenLargestAccounts) (tsc build of a `git archive` of that tree, then `pnpm pack`, run in a temp copy so the SDK worktree stays untouched).
sha256 `5da670238c220bac91b81a041c9bc419c597d10e0941fdad475daf92d9e95be4`. It carries Toly's percolator-cli `src/lean` (see `vendor/percolator-cli/UPSTREAM.json` inside the package) and the 13 companion clients (`vendor/companions/UPSTREAM.json`: companions-int `15a9790c`): Launcher v10, FeedRelay v3, RiskController v8, PositionCustody, EarnTranche, BufferTranche, LongTailVault, BetaGate, stake.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
