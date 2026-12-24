# app/vendor

`percolator-lean-0.2.0-beta.0-e306f681.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `e306f681` (percolator-sdk#960) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `6ba4abdf2486622f8bf9cf62c6f187c0bcb2407987b1bcd3b74a3398f1a2ebd0`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController v9, FeedRelay v3, BufferTranche v8, PositionCustody on the new layout. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
