/**
 * THE v2.2 adapter: the only module the app imports Devnet-v2.2 client ABI from.
 *
 * Pin: percolator-sdk draft PR #406 (branch `feat/v22-sdk`) @ 9f828ba (`@percolatorct/sdk` 9.0.0-candidate, NOT published; the vendored files are unchanged since d98488b, 9f828ba only adds `ACCOUNTS_CREATE_LP_VAULT_V21`, a changelog entry and tests), against the re-cut release candidate
 * (wrapper `release/v22-wrapper-rem` c6ee0b6e, engine bfa3d037). The files next to this one are verbatim local ports of that commit (layout.ts, v22-wire.ts,
 * v22-state.ts, v22-math.ts, v22-stake.ts, v22.ts, slab.ts, v22-lp-share.ts, v22-lp-share-ix.ts, v22-fill-events.ts and the v22 error rows; records/* keep the
 * header of the commit they last changed in: unchanged since ecb6215), with only the imports retargeted at the installed `@percolatorct/sdk` 8.0.0 and the v2.1
 * txv1 port. Same convention as ../../v21/sdk. When 9.0.0 ships: bump the dependency, replace these re-exports with `export * from "@percolatorct/sdk"`, delete the
 * sibling files. Nothing else in the app changes. See docs/V22-APP.md for the pin record and how to re-port.
 *
 * 2026-10-31 (prog #640 + #641 NAV flow tails, engine #299 portfolio layout): v22-nav-flow.ts (new), the 97 / 108 / 110 / 111 builders,
 * presets and tails table in v22.ts, the variant-B row in layout.ts (engine disc 20, 10,607 B) and the #641 ext decoder in records/p2b-earn are
 * ported from percolator-sdk feat/v22-sdk-growth @ d13e1a48 (the merge of #437; those hunks are identical at #437 head f86dcfd); the rest of
 * those files is unchanged. From the same commit: RESCUE_NAV_FLOOR_BPS_V22 500 -> 5_000 in v22-wire.ts (D23 / prog #595). The #436 hunks in
 * d13e1a48 (src/abi/accounts.ts, src/abi/v22-launch-settings.ts) are in files this directory does not vendor.
 *
 * `slab.ts` is exported under its own namespace (`v22Slab`) because it re-declares every v2.1 slab decoder name (the guarded versions).
 */
export * from "./layout";
export * from "./v22-wire";
export * from "./v22-state";
export * from "./v22-math";
export * from "./v22-stake";
export * from "./v22-lot";
export * from "./v22-band";
export * from "./v22";
export * from "./v22-nav-flow";
export * from "./v22-lp-share";
export * from "./v22-lp-share-ix";
export * from "./v22-fill-events";
export * from "./errors-v22";
export * from "./v22-trade-fee";
export * from "./v22-multi-asset-trade";
export * from "./lev-guard-v22";
export * from "./lev-guard-decode-v22";
export * from "./lev-guard-limits-v22";
// R6 (2 Nov): byte-identical copy of percolator-sdk PR #442 src/abi/v22-band-safety-law.ts (sha256 pinned in __tests__/lib/v22/band-safety-law.test.ts).
export * from "./v22-band-safety-law";
export * as v22Slab from "./slab";
export * from "./nft-v3";
export * from "./close-slab-aux-v22";
