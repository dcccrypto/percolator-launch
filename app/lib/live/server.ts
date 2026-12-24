/**
 * The live price server: http (/health) + websocket fan-out over one PriceHub. Everything is configured by `LiveConfig`, read from the environment by scripts/live-price-server.ts;
 * the tests start it with mock sources. No provider key ever reaches a browser: browsers connect here, and this process talks to the exchanges and the RPC.
 */
import { createServer, type Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { AddressInfo } from "node:net";
import { PriceHub } from "./hub";
import { FLUSH_MS, HB_MS, MAJOR_KEYS, MAX_KEYS_PER_CLIENT, parseClientMsg, STALE_MS, isMintKey } from "./protocol";
import { ConnectionLimiter, RateLimiter, createUpgradeGate } from "../chart/ws-guards";
import { PoolSource, POOL_SRC } from "./sources/pool";

export interface LiveConfig {
  port: number; host: string;
  /** source ids per major, best first, e.g. { BTC: ["coinbase","kraken"] } */
  sources: Record<string, string[]>;
  flushMs?: number;
  /** extra allowed Origin values (exact). Empty = any */
  origins?: string[];
  /** the pool source for `mint:` keys (needs the hub, so it is made here) */
  makePool?: (hub: PriceHub) => PoolSource | null;
  /** start the sources against this hub (returns stop) */
  startSources: (hub: PriceHub) => (() => void) | Promise<() => void>;
  log?: (s: string) => void;
}
export interface LiveServer { hub: PriceHub; http: Server; port: number; close: () => Promise<void> }

/**
 * The majors' default sources, best first. Measured over 15 s on 24 Dec, updates per second (BTC / ETH / SOL):
 *   coinbase 15 / 2 / 1.3 (USD, trades)   okx 5.9 / 5.9 / 5.6 (USDT, book mid, every ~150 ms)   kraken 0.7 / 0.1 / 0.3 (USD, trades)   binance 132 / 167 / 26 (USDT, book mid; blocked from US hosts)
 * Default = USD sources first: Coinbase is the index the chart's history already uses and is on the same basis as the chain's Pyth mark. OKX is the first fallback (USDT: a constant
 * 5-7 bps from USD on ETH/SOL in the same test, which the page would show once above DIFF_BPS); Kraken the last. For a faster price on ETH and SOL at the cost of that basis:
 *   LIVE_SOURCES="BTC=coinbase,okx;ETH=okx,coinbase;SOL=okx,coinbase"     (or binance first, where the host may use it)
 */
export const DEFAULT_SOURCES = "coinbase,okx,kraken";
/** parse LIVE_SOURCES: "coinbase,kraken" (all majors) or "BTC=coinbase,okx;SOL=kraken" */
export function parseSources(raw: string | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const all = (raw ?? DEFAULT_SOURCES).trim();
  if (!all.includes("=")) { for (const k of MAJOR_KEYS) out[k] = all.split(",").map((s) => s.trim()).filter(Boolean); return out; }
  for (const part of all.split(";")) { const [k, v] = part.split("="); if (k && v && (MAJOR_KEYS as readonly string[]).includes(k.trim())) out[k.trim()] = v.split(",").map((s) => s.trim()).filter(Boolean); }
  return out;
}

export async function startLiveServer(cfg: LiveConfig): Promise<LiveServer> {
  const log = cfg.log ?? (() => {}), hub = new PriceHub();
  for (const [k, order] of Object.entries(cfg.sources)) hub.setOrder(k, order);
  const pool = cfg.makePool?.(hub) ?? null;
  pool?.start();
  const stopSources = await cfg.startSources(hub);
  const started = Date.now();
  const http = createServer((req, res) => {
    if (req.url === "/health" || req.url === "/") {
      const keys: Record<string, unknown> = {};
      for (const k of hub.subscribedKeys().size ? [...hub.subscribedKeys(), ...MAJOR_KEYS] : MAJOR_KEYS) { const c = hub.current(k); keys[k] = c ? { price: c.price, ageMs: Math.round(c.ageMs), src: c.src, aliveAgeMs: Math.round(hub.aliveAge(k)) } : { aliveAgeMs: Math.round(hub.aliveAge(k)) }; }
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, uptimeS: Math.round((Date.now() - started) / 1000), clients: hub.clientCount(), pools: pool?.size() ?? 0, stats: hub.stats, keys }));
      return;
    }
    res.writeHead(404); res.end();
  });
  const msgs = new RateLimiter(50, 1_000), newMints = new RateLimiter(20, 60_000);
  const wss = new WebSocketServer({
    server: http, maxPayload: 4_096, perMessageDeflate: false,
    verifyClient: createUpgradeGate({ upgrades: new RateLimiter(60, 60_000), connections: new ConnectionLimiter() }),
  });
  wss.on("connection", (ws, req) => {
    if (cfg.origins?.length && !cfg.origins.includes(String(req.headers.origin ?? ""))) { ws.close(1008, "origin"); return; }
    // a client that cannot keep up is cut: it reconnects and needs a fresh price before it shows live (a dropped frame must not leave a price standing)
    const client = hub.addClient((frame) => { if (ws.readyState !== WebSocket.OPEN) return false; if (ws.bufferedAmount > 64 * 1024) { ws.terminate(); return false; } ws.send(frame); return true; });
    const who = String(req.socket.remoteAddress ?? "?");
    ws.on("message", (raw) => {
      if (!msgs.allow(who, Date.now())) { ws.terminate(); return; } // a page changes its set a few times at load; a flood is cut, and a real client reconnects with its full set
      const m = parseClientMsg(raw.toString());
      if (!m) return;
      if (pool) for (const k of m.k.slice(0, MAX_KEYS_PER_CLIENT)) if (isMintKey(k)) { if (pool.knows(k) || newMints.allow(who, Date.now())) pool.ensure(k); } // before the subscription: it makes the key one the hub knows
      hub.setSubscription(client, m.k);
    });
    ws.on("close", () => hub.removeClient(client));
    ws.on("error", () => hub.removeClient(client));
  });
  const flush = setInterval(() => hub.flush(), cfg.flushMs ?? FLUSH_MS);
  const hb = setInterval(() => hub.heartbeat(), HB_MS);
  const sweep = setInterval(() => pool?.sweep(hub.subscribedKeys()), 15_000);
  await new Promise<void>((r) => http.listen(cfg.port, cfg.host, r));
  const port = (http.address() as AddressInfo).port;
  log(`[live] listening ${cfg.host}:${port} sources=${JSON.stringify(cfg.sources)} stale=${STALE_MS}ms flush=${cfg.flushMs ?? FLUSH_MS}ms`);
  return {
    hub, http, port,
    close: async () => { clearInterval(flush); clearInterval(hb); clearInterval(sweep); stopSources(); await pool?.stop(); for (const c of wss.clients) c.terminate(); await new Promise<void>((r) => wss.close(() => r())); await new Promise<void>((r) => http.close(() => r())); },
  };
}
export { POOL_SRC };
