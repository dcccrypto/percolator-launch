# Percolator: the website

The web app of [Percolator](https://devnet.percolator.trade), an exchange for perpetual futures on Solana: trade, launch a market, stake, and see your positions. The exchange is written in [Lean](https://lean-lang.org) around [Toly's Percolator engine](https://github.com/aeyakovenko/percolator-lean).

**Not audited. It runs on devnet with test money only.**

- Try it: [devnet.percolator.trade](https://devnet.percolator.trade) (desktop or phone)
- Program ids, source links and the public data address: [devnet.percolator.trade/developers](https://devnet.percolator.trade/developers)
- To trade there: connect a Solana wallet set to devnet. **Get test USDC** gives you play money and a little devnet SOL for fees, once a day per wallet.
- Devnet runs the branch **`longtail/ux-1226`**. Other branches, including `playground` and `main`, hold older versions of this app.

## How a market works

- Anyone can launch a market for a Solana token that has enough liquidity, without asking us. Token markets get their price from our own price feeds, so a token needs no oracle of its own.
- The creator funds the market's vault, and the vault takes the other side of every trade, so you do not wait for someone else to fill you. Leverage goes up as the vault grows and comes down if it shrinks.
- Anyone can stake in the market's insurance fund, which covers a loss when a trader cannot.
- In a new market, trading fees go 48% to the vault, 16% to the creator, 16% to stakers and 20% to the protocol.

## Run it on your machine

Needs Node 22, pnpm 9, git and curl. No keys.

```bash
git clone -b longtail/ux-1226 https://github.com/dcccrypto/percolator-launch && cd percolator-launch
pnpm install --frozen-lockfile

# the public addresses of the devnet deployment
curl -sSfO https://raw.githubusercontent.com/dcccrypto/percolator-infra/main/hosts/manifest/devnet2/stack-manifest.public.json

export NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_DEFAULT_NETWORK=devnet
export NEXT_PUBLIC_LEAN_DEPLOYMENT="$(cat stack-manifest.public.json)"
export NEXT_PUBLIC_LEAN_INDEXER_URL=https://devnet-indexer-aws.percolator.trade
export LEAN_PUSHFEED_PROGRAM="$(node -p 'require("./stack-manifest.public.json").programs.push_feed.id')"
export LEAN_PUSHFEED_SET="$(node -p 'require("./stack-manifest.public.json").singletons.pushSet')"

cd app && pnpm dev
```

Open <http://localhost:3000/markets>. This gives you the devnet markets to look around and work on; to trade, use the site above.

- The free public devnet node limits how often you may ask. If the list is empty or slow, wait a minute and reload, or set `APP_DEVNET_RPC_URL` to a devnet node of your own.
- Without `NEXT_PUBLIC_PERCOLATOR_ENGINE=lean` you get the older app, not what devnet runs.
- The TradingView chart library is licensed and not in this repository; a local run uses a simpler built-in chart.

## Test it

From the top of the repository:

```bash
cd app
pnpm vitest run __tests__/engine   # the part that talks to the Lean programs
pnpm vitest run                    # the whole suite, as CI runs it; much longer
```

## What is where

| Path | What it holds |
|---|---|
| [`app/`](app) | The Next.js app: pages, API routes, components |
| [`app/lib/engine/`](app/lib/engine) | The core code that reads from and writes to the Lean programs ([README](app/lib/engine/README.md)) |
| [`app/vendor/`](app/vendor) | The TypeScript client as the app uses it, from [percolator-sdk](https://github.com/dcccrypto/percolator-sdk) |
| [`e2e/`](e2e) | Browser tests |

Many other documents in this repository were written for earlier versions and may not match what runs.

## The other repositories

| Repository | What it is | Branch devnet runs |
|---|---|---|
| [percolator-lean](https://github.com/dcccrypto/percolator-lean/tree/rw/launch) | Programs and proofs | `rw/launch` |
| **percolator-launch** (here) | The website | `longtail/ux-1226` |
| [percolator-sdk](https://github.com/dcccrypto/percolator-sdk/tree/rw/core-rewrite/lean) | TypeScript client (`lean/`) | `rw/core-rewrite` |
| [percolator-oracle-keeper](https://github.com/dcccrypto/percolator-oracle-keeper/tree/rw/longtail-keeper) | Keeper, and [price robots](https://github.com/dcccrypto/percolator-oracle-keeper/tree/rw/feed-room-devnet) | `rw/longtail-keeper`, `rw/feed-room-devnet` |
| [percolator-indexer](https://github.com/dcccrypto/percolator-indexer/tree/idx/pool-closes) | Trade history and public data | `idx/pool-closes` |
| [percolator-infra](https://github.com/dcccrypto/percolator-infra) | Hosting | `main` |

Devnet's servers run pinned commits of these branches (named in percolator-infra's [`images.yml`](https://github.com/dcccrypto/percolator-infra/blob/main/.github/workflows/images.yml)), so a branch can be ahead of what runs.

## Found a bug?

Thank you, please tell us. [Open an issue](https://github.com/dcccrypto/percolator-launch/issues) with what you did, what you expected and what you saw; a wallet address or a transaction signature helps a lot.

If it could lose someone money, or let someone do what they should not, please **report it privately** instead: [report a vulnerability](https://github.com/dcccrypto/percolator-launch/security/advisories/new). That one form covers the website, the programs and the servers. See [SECURITY.md](SECURITY.md).

## Licence

[Apache-2.0](LICENSE).
