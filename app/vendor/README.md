# app/vendor

`percolator-lean-0.1.0-alpha.0-5f9c73b.tgz` = `@percolator/lean` packed (`pnpm build && pnpm pack`) from dcccrypto/percolator-sdk branch `feat/lean-sdk` @ `5f9c73b` (draft percolator-sdk#930), directory `lean/`.
sha256 `4f3708a6f777552d4f8cb969c8b05fad271113b2051650893825374066d1a21b`. It vendors aeyakovenko/percolator-cli `src/lean` @ `e522b98` byte-for-byte (see `vendor/percolator-cli/UPSTREAM.json` inside the package) and speaks the deployed percolator-lean `d8dee78` ABI.

Temporary: replace the `file:` dependency with the published / git dependency once percolator-sdk#930 lands (same API; only `app/package.json` and the lockfile change). Nothing in the app imports it on the rust engine path except through `lib/engine/loader.ts` (dynamic import).
