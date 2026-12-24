# Percolator Devnet V2 — deployment addresses

Live app: **https://play.percolator.trade** (devnet v2, open to the first 1,000 on the waitlist via https://percolator.trade/playground).
Cluster: **Solana devnet**. Collateral: Sim-USDC (devnet test token, no value).

## Programs

| Program | Address |
|---|---|
| Wrapper (Percolator program) | `ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB` |
| Matcher | `EDKKgRaVHna6FCxiY1kgMzegD9rpaN1nwJNSzAzeBUBX` |
| Stake | `VmpVUArRnVkrjaPXQ2qaqCQa3ZrZFgsz7rjeALitF5w` |
| NFT | `EMYT15LZWaP7Mmmm245kQPbrTyVjG16yZiU9kfNTF3GZ` |

These are the same values as `app/lib/program-ids.ts` (`DEVNET_PROGRAM_IDS`).

## Markets (snapshot, 2026-10-02)

Every V2 market is an account **owned by the wrapper program above**. Anyone can launch a market, so this list grows — the live list is https://play.percolator.trade/markets. Older registry entries owned by previous programs (`GnwdeQr…`, `DhSkE7…`) are **not** V2.

| Market | Market (slab) account |
|---|---|
| Percolator | `9EPm8nB8Fs7WcEZgE1WGFPTGc6rAzD6GhFJyMm4dEFHn` |
| TRENDS | `Fz5JfUcbEdt5DNSNwZpBn2dZ7NpN8MnvJMiYjnqMacMh` |
| SI | `CeRP5hdDuLxmXQ1aNaUmrkBiYASQHumZiNzN8jpZy3CU` |
| MICRO | `AwfiVkCVpWcgjQuXh5LvGZuYo7Xn7KRjhDFxV7N7w2Ej` |
| NPC | `Fyg7RPVPybfRZeWCkRN9jHhd9NZrUqNWBRV2t7AReTFV` |
| STONK | `4EGvEGdLY2i9JeApJ8cEjkFehuSXpzfo11BBJarB7MTw` |
| PUTIN | `Ev5DZC5FGav5ZptzoAQqkn4JbYyRk3e7nXKTRznfzd6d` |
| OTC | `6Y4bfYLWrhabgzU4p3onx9CeW1jCKjGjjSCaoCHf2Q9R` |
| backpack | `CzKfk54TNja7UQFyDrHfad8pKSU3QkteZhDhQwkSLDcQ` |
| Jimothy | `CzKxVxPm9gpt7eyQ3xJKh57EMT6i5bep5Swu9NRcpzCh` |

Only complete, listed markets are included (markets with an unfinished setup are left out).

## App RPC (devnet)

The app's server side (`/api/rpc`, which every browser RPC call goes through, and `getServerConnection`) uses an ordered list of
RPC endpoints and moves to the next one on HTTP 429, 5xx, a timeout or a quota error. A failed endpoint is skipped for 30 s (doubling up
to 5 min, or longer if the provider sends `Retry-After`). Code: `app/lib/rpc-upstreams.ts` (`appDevnetRpcUrls`).

| Variable (server env only) | Value | Default when unset |
|---|---|---|
| `APP_DEVNET_RPC_URLS` | Comma-separated https URLs, tried in order. `https://api.devnet.solana.com` is always added last. | The keyless list below |
| `APP_MAINNET_RPC_URLS` | Same, for a mainnet deployment (no public RPC is added) | Unchanged mainnet behaviour |

**Keyless default (no env set):**
1. `https://api.devnet.solana.com`: Solana's public devnet RPC, no key. Measured 8 Dec 2026: `getSlot` p50 67 ms from the UK.
2. `https://solana-devnet.api.onfinality.io/public`: OnFinality public devnet, no key (the hedge). Measured `getSlot` p50 about 290 ms. Their page (checked 8 Dec 2026) says 5 requests/s.
   On 8 Dec 2026 the live response headers said `x-ratelimit-limit-sec: 1` and `x-ratelimit-limit-day: 1000`, per caller IP.

The public RPC went first on 8 Dec 2026 because it is about 4x faster; its entry below keeps its own limits:

- Solana public devnet limits: 100 requests / 10 s per IP, 40 per method / 10 s,
   40 connections per IP, 100 MB / 30 s (Solana docs). Response headers on 8 Dec 2026: `x-ratelimit-rps-limit: 250`,
   `x-ratelimit-method-limit: 150`, `x-ratelimit-conn-limit: 40`. Not meant for production.

Both limits are per IP. On Vercel, server functions share outbound IPs, so expect either to hit its limit on busy days (OnFinality's 1,000/day first).
The app then moves to the other one on its own.

**Rules**
- Never put the keeper's RPC key (or any paid key) in the app. The keeper has its own keys, so app traffic cannot use up the keeper's
  credits.
- Never put an RPC key in a `NEXT_PUBLIC_*` variable: those are copied into every visitor's browser. Two checks enforce this.
  `lib/public-env-guard.ts` removes such a variable before `next build`. `scripts/check-bundle-rpc-keys.mjs` runs after `next build`
  and fails the build if a key-like RPC URL is in `.next/static`.
- The old single-URL names still work: `APP_DEVNET_RPC_URL`, then `DEVNET_RPC_URL`, then `SOLANA_RPC_URL` come first, followed by
  `DEVNET_RPC_FALLBACK_URLS` or else the keyless list. `HELIUS_*_API_KEY` and `NEXT_PUBLIC_HELIUS_RPC_URL` are no longer used on devnet.

**Adding a key later (config only, no code change):** create an app-only key that is separate from the keeper's, restricted to the app's
domains where the provider allows it (paid Triton or Helius later). Put it first in `APP_DEVNET_RPC_URLS`, for example
`APP_DEVNET_RPC_URLS=https://<app-key-url>,https://solana-devnet.api.onfinality.io/public`. The public RPC is still added last.
Browser WebSockets use `wss://api.devnet.solana.com` unless `NEXT_PUBLIC_HELIUS_WS_API_KEY` is set. Leave it unset on devnet so no
key reaches the browser.

## Reporting issues

- **Security findings and exploit paths:** report them **privately** at https://github.com/dcccrypto/percolator-launch/security/advisories/new (GitHub private vulnerability reporting). Do not open a public issue for them. See [SECURITY.md](./SECURITY.md).
- **Other bugs:** open an issue at https://github.com/dcccrypto/percolator-launch/issues.
