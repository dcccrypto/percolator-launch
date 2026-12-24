# Lean app: devnet and mainnet-beta by environment

One build per cluster, the same code. Nothing here has been deployed to mainnet.

| what | variable | where | notes |
|---|---|---|---|
| cluster of the build | `NEXT_PUBLIC_LEAN_CLUSTER` = `devnet` \| `mainnet-beta` (alias `mainnet`) \| `local` | build time (public) | unset: `NEXT_PUBLIC_DEFAULT_NETWORK` (`devnet` \| `mainnet`), else `devnet`. If both are set they must agree, otherwise the page shows `CLUSTER CONFIG ERROR` and the engine does not start |
| Lean manifest | `NEXT_PUBLIC_LEAN_DEPLOYMENT_URL` (or inline `NEXT_PUBLIC_LEAN_DEPLOYMENT`) | build time (public keys only) | a stack manifest (`percolator-lean-stack/1`); for mainnet the release manifest, validated with `deploy/config/validate-manifest.mjs --strict` (percolator-lean) |
| add-on manifest | `NEXT_PUBLIC_LEAN_ADDONS` / `_URL` | build time | optional; the stack manifest already carries the add-ons |
| RPC upstreams | `APP_MAINNET_RPC_URLS` / `APP_DEVNET_RPC_URLS` (comma list, https, ordered) | SERVER only | behind `/api/rpc` (`lib/rpc-upstreams.ts`, PR #4053 / #4056); keys live here, never in `NEXT_PUBLIC_*`. Fallbacks are genesis-checked |
| browser RPC override | `NEXT_PUBLIC_LEAN_RPC_URL` | build time | keyless only; `lib/public-env-guard.ts` removes any value with a key from the build (names only are logged) |
| history indexer | `NEXT_PUBLIC_LEAN_INDEXER_URL` | build time | a mainnet-beta build takes https only (loopback http excepted) |

## Fail-closed rules (lib/engine/cluster.ts; tests: `__tests__/engine/cluster.test.tsx`)
- A mainnet-beta build refuses a manifest that is not for mainnet-beta, names no network, has no or another `genesisHash`, still has `UNSET` / `<placeholder>` values, or carries a mock mode. A devnet build refuses a mainnet manifest. Applies to the engine manifest and to the add-on loader.
- Before the engine adapter is built the RPC the app reads through must answer `getGenesisHash` with the build's cluster (this also covers the operator-set primary of `/api/rpc`, which the proxy does not vet).
- The cluster badge (`DEVNET` / `MAINNET-BETA` in red / `LOCAL`) is shown next to the title on the Lean page.
- The test-USDC faucet is a devnet feature: it is off unless the build is devnet, an inlined manifest (if any) is devnet's, a faucet key is set (`LEAN_FAUCET_KEYPAIR_FILE`, or `LEAN_FAUCET_KEYPAIR` as a JSON byte array) and the RPC is devnet. A mainnet cluster or manifest turns it off even with a key file and a devnet RPC. A manifest served from `NEXT_PUBLIC_LEAN_DEPLOYMENT_URL` is not fetched server-side by the faucet; on a devnet build the app refuses a mainnet manifest anyway, and `/api/lean/faucet` still needs the RPC genesis to be devnet's.
- `local` (a loopback validator for the e2e tests) needs `NEXT_PUBLIC_LEAN_CLUSTER=local`; the two `*.it.test` journeys set it.

## Not covered
Wallet adapter network and the legacy (rust engine) pages still follow `getNetwork()`; Vercel project settings and domains; a cluster field in the indexer's `/health` (the app cannot yet check that the indexer is the same cluster).

## Note: the RPC proxy has its own default
`/api/rpc` defaults to mainnet and does not read `NEXT_PUBLIC_LEAN_CLUSTER`. A devnet deployment must also set `NEXT_PUBLIC_DEFAULT_NETWORK=devnet` (and a mainnet one `mainnet`), otherwise the proxy and the Lean engine disagree; the genesis check then refuses to start the engine, but nothing else should rely on that. Set both together.
