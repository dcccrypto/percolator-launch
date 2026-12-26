#!/usr/bin/env npx tsx
/**
 * live-price-server.ts: the one server-side stream of live prices (lib/live). Browsers connect here (LIVE_PRICE_WS_URL on the app); nobody else holds a provider key.
 *
 *   majors   BTC ETH SOL   exchange websockets (public, no key): LIVE_SOURCES (default in lib/live/server.ts DEFAULT_SOURCES): "coinbase,kraken" for all, or "BTC=coinbase,okx;SOL=kraken". Pyth: add `pyth` + LIVE_HERMES_URL/LIVE_HERMES_KEY.
 *   tokens   mint:<mint>   the token's own pool, by account notifications on LIVE_POOL_WS_URL (LIVE_POOLS=off turns it off)
 *
 *   LIVE_PORT (8837)  LIVE_BIND (127.0.0.1)  LIVE_FLUSH_MS (100)  LIVE_ORIGINS (comma list of allowed Origins, empty = any)
 *   LIVE_POOL_RPC_URL / LIVE_POOL_WS_URL   mainnet RPC for pools. Free default: api.mainnet-beta.solana.com. Helius Business: https://mainnet.helius-rpc.com/?api-key=... and wss://mainnet.helius-rpc.com/?api-key=...
 *   LIVE_MAX_POOLS (40)
 *   LIVE_MARKETS_URL   the app's GET /api/lean/feeds: the tokens that have a market. No pool is watched for any other, and none at all while this is unset
 *   LIVE_INDEXER_URL   the Lean indexer whose push stream is relayed (unset = prices only). LIVE_INDEXER_DEX   its deployment, only needed while the indexer has no portfolio on record
 * Keys are read from the environment and never logged.
 */
import { Connection } from "@solana/web3.js";
import { startLiveServer, parseSources } from "../lib/live/server";
import { dexOf } from "../lib/live/relay";
import { ADAPTERS, startExchange, type Sym } from "../lib/live/sources/exchange";
import { startPyth } from "../lib/live/sources/pyth";
import { PoolSource, DEX_OF_CODE, type PoolDex } from "../lib/live/sources/pool";
import { PageReader } from "../lib/feeds/page-read";
import { MarketMints, feedListFrom } from "../lib/feeds/market-mints";
import { POOL_RULE } from "../lib/live/protocol";

const env = process.env, log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);
const sources = parseSources(env.LIVE_SOURCES);
const markets = env.LIVE_MARKETS_URL ? new MarketMints(feedListFrom(env.LIVE_MARKETS_URL)) : null;
const poolsOn = (env.LIVE_POOLS ?? "on") !== "off" && !!markets; // no list of markets = a visitor could name any token: no pools
const poolRpc = env.LIVE_POOL_RPC_URL || "https://api.mainnet-beta.solana.com";
const poolWs = env.LIVE_POOL_WS_URL || undefined; // undefined: web3.js derives wss:// from the http URL
const conn = poolsOn ? new Connection(poolRpc, { commitment: "confirmed", wsEndpoint: poolWs }) : null;
/** which pool: the same rule as the page's own read (lib/feeds/page-pool.ts) */
const choose = new PageReader({ rpcUrl: poolRpc, maxTokens: 500, newPerMin: 120, listed: async (m) => !!markets && markets.listed(m) });

async function main(): Promise<void> {
if (!markets) log("[live] LIVE_MARKETS_URL is unset: token pools are off (majors only)");
await markets?.refresh();
const server = await startLiveServer({
  port: Number(env.LIVE_PORT ?? env.PORT ?? 8837), host: env.LIVE_BIND ?? "127.0.0.1", sources, log,
  flushMs: env.LIVE_FLUSH_MS ? Number(env.LIVE_FLUSH_MS) : undefined,
  // the indexer whose /lean/stream is read ONCE here and relayed to every browser over the same socket (lib/live/protocol.ts); unset = price frames only
  indexerUrl: env.LIVE_INDEXER_URL || undefined,
  markets: markets ?? undefined, poolRule: poolsOn ? POOL_RULE : undefined,
  // which deployment that indexer serves: asked from the indexer itself; LIVE_INDEXER_DEX is the answer for one that has no records yet
  indexerDex: async () => (await dexOf(env.LIVE_INDEXER_URL!)) ?? (env.LIVE_INDEXER_DEX || null),
  origins: (env.LIVE_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  makePool: (hub) => (conn ? new PoolSource({
    hub, conn, maxPools: Number(env.LIVE_MAX_POOLS ?? 40), log,
    solUsdE6: () => { const c = hub.current("SOL"); return c ? BigInt(Math.round(c.price * 1e6)) : undefined; },
    resolve: async (mint) => {
      const p = await choose.poolOf(mint);
      return p ? { pool: p.pool, dex: DEX_OF_CODE[p.dex] as PoolDex } : null;
    },
  }) : null),
  startSources: (hub) => {
    const stops: (() => void)[] = [];
    const byAdapter = new Map<string, Sym[]>();
    for (const [sym, order] of Object.entries(sources)) for (const id of order) if (id !== "pyth") byAdapter.set(id, [...(byAdapter.get(id) ?? []), sym as Sym]);
    for (const [id, syms] of byAdapter) { const a = ADAPTERS[id]; if (!a) { log(`[live] unknown source ${id}`); continue; } stops.push(startExchange({ adapter: a, syms, hub, log })); }
    if (Object.values(sources).some((o) => o.includes("pyth")) && env.LIVE_HERMES_URL) stops.push(startPyth({ hub, syms: ["BTC", "ETH", "SOL"], url: env.LIVE_HERMES_URL, key: env.LIVE_HERMES_KEY, authHeader: env.LIVE_HERMES_AUTH_HEADER, log }));
    return () => stops.forEach((s) => s());
  },
});
process.on("SIGTERM", () => void server.close().then(() => process.exit(0)));
process.on("SIGINT", () => void server.close().then(() => process.exit(0)));
}
main().catch((e) => { console.error("[live] fatal", e instanceof Error ? e.message : e); process.exit(1); });
