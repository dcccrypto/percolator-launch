# app/vendor

`percolator-lean-0.2.0-beta.0-6e3d74f.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `6e3d74f` (percolator-sdk#964) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `14e22282732085bc284a2f99294114577dad950bcd69e44694dc440e629f55e0`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController with pool config 7 (direct trades) and 8 (signed orders), FeedRelay v3. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
