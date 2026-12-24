# app/vendor

`percolator-lean-0.2.0-beta.0-d7f77044.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `d7f77044` (percolator-sdk#959) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `cae03e42aa251d1d26e34ec6a6f8839ff7ed311b7c9fb515c1413b0f16744dba`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController v9, FeedRelay v3, BufferTranche v8, PositionCustody on the new layout. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
