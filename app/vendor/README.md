# app/vendor

`percolator-lean-0.1.0-alpha.0-b9e0c8c.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk branch `feat/lean-sdk` @ `b9e0c8c` (368c202 + program-keyed companion errors, `risk-canonical`: list / classify a market's RiskController cfgs) (tsc build of that tree, then `pnpm pack`, run in a temp copy so the SDK worktree stays untouched).
sha256 `763205a86e337ce3d029b83bf96f3bdc3bb7030e31d7f6c020a6c604a73cb82f`. It carries Toly's percolator-cli `src/lean` (see `vendor/percolator-cli/UPSTREAM.json` inside the package) and the 13 companion clients (`vendor/companions/UPSTREAM.json`: companions-int `15a9790c`): Launcher v10, FeedRelay v3, RiskController v8, PositionCustody, EarnTranche, BufferTranche, LongTailVault, BetaGate, stake.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
