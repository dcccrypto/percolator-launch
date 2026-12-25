# app/vendor

`percolator-lean-0.2.0-beta.0-c9e3beb9.tgz` = `@percolator/lean` packed from the `lean/` directory of dcccrypto/percolator-sdk @ `c9e3beb9` (percolator-sdk#959) (the SDK for the rewritten Core and its rewritten add-ons, `coreRules: "rewrite-v1"`).
sha256 `a69176c90c4507fa7c0d9b9cbc034d5013d711f707f0dc7cb6a3defc79c7a983`. It speaks to no older deployment: Dex 80 B, Market 424 B, Portfolio 904 B, Launcher v11, RiskController v9, FeedRelay v3, BufferTranche v8, PositionCustody on the new layout. Gone: the shared LP vault, EarnTranche, the two settlement accounts.

The entry `@percolator/lean` is browser-safe. The vendored companion clients still call `Buffer.readBig*`/`writeBig*`, so the app bundle must provide the `buffer` package (>= 6) as `Buffer`; see `next.config.ts` and `__tests__/engine/browser-bundle.test.ts`.

Temporary: replace the `file:` dependency with the published / git dependency once the SDK lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
