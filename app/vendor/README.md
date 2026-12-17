# app/vendor

`percolator-lean-0.1.0-alpha.0-368c202.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk branch `feat/lean-sdk` @ `368c202` (tsc build of that tree, then `pnpm pack`, run in a temp copy so the SDK worktree stays untouched).
sha256 `7ec92faf381790d0a6ef3c775f70ded9cb3284a7b49a94f231cbcae290402542`. It carries Toly's percolator-cli `src/lean` (see `vendor/percolator-cli/UPSTREAM.json` inside the package) and the 13 companion clients (`vendor/companions/UPSTREAM.json`: companions-int `15a9790c`): Launcher v10, FeedRelay v3, RiskController v8, PositionCustody, EarnTranche, BufferTranche, LongTailVault, BetaGate, stake.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
