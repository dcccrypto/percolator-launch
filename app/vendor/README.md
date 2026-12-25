# app/vendor

`percolator-lean-0.2.0-beta.0-af61aa6.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `af61aa6` (percolator-sdk#964) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `474bd62006f1eaca6035d35e87aa09205ac42b4de745c5978606cce48db18877`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController with pool config 7 (direct trades) and 8 (signed orders), FeedRelay v3. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
