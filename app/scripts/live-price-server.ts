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
 *   LIVE_INDEXER_URL   the Lean indexer whose push stream is relayed (unset = prices only). LIVE_INDEXER_DEX   its deployment, only needed while the indexer has no portfolio on record
 * Keys are read from the environment and never logged.
 */
import { Connection } from "@solana/web3.js";
import { startLiveServer, parseSources } from "../lib/live/server";
import { dexOf } from "../lib/live/relay";
import { ADAPTERS, startExchange, type Sym } from "../lib/live/sources/exchange";
import { startPyth } from "../lib/live/sources/pyth";
import { PoolSource, pickPool, type PoolDex } from "../lib/live/sources/pool";
import { collectFacts } from "../lib/feeds/collect";

const env = process.env, log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);
const sources = parseSources(env.LIVE_SOURCES);
const poolsOn = (env.LIVE_POOLS ?? "on") !== "off";
const poolRpc = env.LIVE_POOL_RPC_URL || "https://api.mainnet-beta.solana.com";
const poolWs = env.LIVE_POOL_WS_URL || undefined; // undefined: web3.js derives wss:// from the http URL
const conn = poolsOn ? new Connection(poolRpc, { commitment: "confirmed", wsEndpoint: poolWs }) : null;
const resolveCache = new Map<string, { at: number; v: { pool: string; dex: PoolDex } | null }>();

async function main(): Promise<void> {
const server = await startLiveServer({
  port: Number(env.LIVE_PORT ?? env.PORT ?? 8837), host: env.LIVE_BIND ?? "127.0.0.1", sources, log,
  flushMs: env.LIVE_FLUSH_MS ? Number(env.LIVE_FLUSH_MS) : undefined,
  // the indexer whose /lean/stream is read ONCE here and relayed to every browser over the same socket (lib/live/protocol.ts); unset = price frames only
  indexerUrl: env.LIVE_INDEXER_URL || undefined,
  // which deployment that indexer serves: asked from the indexer itself; LIVE_INDEXER_DEX is the answer for one that has no records yet
  indexerDex: async () => (await dexOf(env.LIVE_INDEXER_URL!)) ?? (env.LIVE_INDEXER_DEX || null),
  origins: (env.LIVE_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  makePool: (hub) => (conn ? new PoolSource({
    hub, conn, maxPools: Number(env.LIVE_MAX_POOLS ?? 40), log,
    solUsdE6: () => { const c = hub.current("SOL"); return c ? BigInt(Math.round(c.price * 1e6)) : undefined; },
    resolve: async (mint) => {
      const hit = resolveCache.get(mint);
      if (hit && Date.now() - hit.at < (hit.v ? 600_000 : 60_000)) return hit.v;
      // pool discovery only: DexScreener's pair list, each pool checked on chain. A stub token row keeps Jupiter's (rate-limited) search out of the live path; what a token is allowed to trade is decided elsewhere
      const stub = { id: mint, symbol: "", name: "", icon: null, decimals: 0, holderCount: null, topHoldersPct: null, isVerified: true, firstPoolMs: null, usdPrice: null };
      const [f] = await collectFacts([mint], fetch, [stub], true);
      const p = f ? pickPool(f.pools) : null;
      const v = p ? { pool: p.pool, dex: p.dex } : null;
      if (resolveCache.size >= 500) resolveCache.delete(resolveCache.keys().next().value as string); // bounded: a visitor can name any mint
      resolveCache.set(mint, { at: Date.now(), v });
      return v;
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
