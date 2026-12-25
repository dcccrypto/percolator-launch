# app/vendor

`percolator-lean-0.2.0-beta.0-7199474.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `7199474` (percolator-sdk#964) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `383340aa1c73b61e4044438b5978c9ed47bd402b1527f7a0a79a4a134d0ad866`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController with pool config 7 (direct trades) and 8 (signed orders), FeedRelay v3. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
