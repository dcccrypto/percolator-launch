/**
 * The live price server: http (/health) + websocket fan-out over one PriceHub. Everything is configured by `LiveConfig`, read from the environment by scripts/live-price-server.ts;
 * the tests start it with mock sources. No provider key ever reaches a browser: browsers connect here, and this process talks to the exchanges and the RPC.
 */
import { createServer, type Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { AddressInfo } from "node:net";
import { PriceHub, type HubClient } from "./hub";
import { FLUSH_MS, HB_MS, MAJOR_KEYS, MAX_KEYS_PER_CLIENT, parseClientMsg, parseFeedSub, parseMintKey, STALE_MS, isMintKey, type FeedSub, type ServerMsg } from "./protocol";
import { IndexerRelay } from "./relay";
import { ConnectionLimiter, RateLimiter, clientKey, createUpgradeGate } from "../chart/ws-guards";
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
  /** the tokens that have a market: no pool is watched for any other (lib/feeds/market-mints.ts); unset = any (tests) */
  markets?: { has: (mint: string) => boolean; listed: (mint: string) => Promise<boolean> };
  /** the pool rule the pool source follows, told to every client */
  poolRule?: number;
  /** the indexer's base url (its /lean/stream is read ONCE here and relayed to every browser that asks for it, see protocol.ts); absent = no feed frames */
  indexerUrl?: string;
  /** which deployment (dex) that indexer serves (relay.ts dexOf); sent with every beat, so a page of another deployment does not trust this feed */
  indexerDex?: () => Promise<string | null>;
  /** a test seam for the relay's fetch */
  relayFetch?: typeof fetch;
  /** start the sources against this hub (returns stop) */
  startSources: (hub: PriceHub) => (() => void) | Promise<() => void>;
  log?: (s: string) => void;
}
export interface LiveServer { hub: PriceHub; http: Server; port: number; relay: IndexerRelay | null; close: () => Promise<void> }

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
  const log = cfg.log ?? (() => {}), hub = new PriceHub({ offers: { ...(cfg.poolRule ? { rule: cfg.poolRule } : {}), feed: !!cfg.indexerUrl } });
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
      res.end(JSON.stringify({ ok: true, uptimeS: Math.round((Date.now() - started) / 1000), clients: hub.clientCount(), pools: pool?.size() ?? 0, ...(pool ? { subs: pool.subs(), poolStats: pool.stats } : {}), stats: hub.stats, keys }));
      return;
    }
    res.writeHead(404); res.end();
  });
  const msgs = new RateLimiter(50, 1_000), newMints = new RateLimiter(20, 60_000);
  // the indexer feed: one relay, per-client filters (trade rows of the client's traders OR on its markets; marks, beats and resets to every client that turned the feed on)
  const feedSubs = new Map<unknown, { send: (f: string) => boolean; sub: FeedSub }>();
  const fan = (m: ServerMsg, pick?: (s: FeedSub) => boolean): void => { const f = JSON.stringify(m); for (const c of feedSubs.values()) if (c.sub.on && (!pick || pick(c.sub))) c.send(f); };
  const relay = cfg.indexerUrl ? new IndexerRelay(cfg.indexerUrl, {
    beat: (b) => fan({ t: "bt", ...b }),
    marks: (rows) => fan({ t: "mk", d: rows }),
    row: (kind, row) => fan({ t: "tr", k: kind, d: row }, (s) => kind === "market" || s.tr.includes(String(row.trader)) || s.mk.includes(String(row.slab_address))),
    reset: () => fan({ t: "rs" }),
  }, { log, fetch: cfg.relayFetch, identify: cfg.indexerDex }) : null;
  relay?.start();
  /** who sits behind each client, for the share of the pool places (below) */
  const whoOf = new Map<HubClient, string>();
  const mintsOf = (keys: Iterable<string>): string[] => [...keys].flatMap((k) => parseMintKey(k)?.mint ?? []);
  /**
   * Every place is taken: a token goes whose watchers ALL hold more than the newcomer would (whose own number is what the message that is being read asks for and already has): the one with
   * the fewest watchers, then of the address that holds most. So nobody can keep the places by holding them, alone or with other addresses that watch the same tokens, and two visitors
   * with the same number do not take turns pushing each other out.
   */
  const makeRoom = (pool: PoolSource, client: HubClient, who: string, asked: readonly string[]): void => {
    const by = new Map<string, Set<string>>(), holders = new Map<string, Set<string>>();
    for (const [c, w] of whoOf) for (const m of mintsOf(c === client ? asked : [...c.keys].filter((k) => pool.knows(k)))) { by.set(w, (by.get(w) ?? new Set()).add(m)); holders.set(m, (holders.get(m) ?? new Set()).add(w)); }
    // a place that nobody watches any more is the first to go: whoever took it has left
    const left = pool.places().find((m) => !holders.has(m)); if (left && pool.release(left)) return;
    const mine = by.get(who)?.size ?? 0;
    const has = (w: string): number => by.get(w)!.size, most = (ws: Set<string>): number => Math.max(...[...ws].map(has));
    const open = [...holders].filter(([, ws]) => [...ws].every((w) => w !== who && has(w) >= mine + 2)).sort(([, a], [, b]) => a.size - b.size || most(b) - most(a));
    for (const [m] of open) if (pool.release(m)) return;
  };
  const wss = new WebSocketServer({
    server: http, maxPayload: 4_096, perMessageDeflate: false,
    verifyClient: createUpgradeGate({ upgrades: new RateLimiter(60, 60_000), connections: new ConnectionLimiter() }),
  });
  wss.on("connection", (ws, req) => {
    if (cfg.origins?.length && !cfg.origins.includes(String(req.headers.origin ?? ""))) { ws.close(1008, "origin"); return; }
    // a client that cannot keep up is cut: it reconnects and needs a fresh price before it shows live (a dropped frame must not leave a price standing)
    const client = hub.addClient((frame) => { if (ws.readyState !== WebSocket.OPEN) return false; if (ws.bufferedAmount > 64 * 1024) { ws.terminate(); return false; } ws.send(frame); return true; });
    const who = clientKey(req.headers["x-forwarded-for"], req.socket.remoteAddress); // the same key as the upgrade gate: behind a proxy every browser has the proxy's address
    let turn = 0; // which "feed on" the running snapshot belongs to
    // every current mark, 200 at a time, the next part only once the last one has left: a long list cannot fill this client's own buffer. Each row is read when it is sent, so it never overwrites a newer push
    const snapshot = async (mine: number): Promise<void> => {
      const keys = [...relay!.marks.keys()];
      for (let i = 0; i < keys.length; i += 200) {
        const d = keys.slice(i, i + 200).flatMap((k) => { const r = relay!.mark(k); return r ? [r] : []; });
        if (!d.length) continue;
        const ok = await new Promise<boolean>((r) => { if (ws.readyState !== WebSocket.OPEN) r(false); else ws.send(JSON.stringify({ t: "mk", d }), (e) => r(!e)); });
        if (!ok || mine !== turn) return;
      }
    };
    const send = (frame: string): boolean => { if (ws.readyState !== WebSocket.OPEN) return false; if (ws.bufferedAmount > 64 * 1024) { ws.terminate(); return false; } ws.send(frame); return true; };
    whoOf.set(client, who);
    let queue: Promise<void> = Promise.resolve(); // one browser's messages are taken in their order, also when one waits for the list of markets
    ws.on("message", (raw) => {
      if (!msgs.allow(who, Date.now())) { ws.terminate(); return; } // a page changes its set a few times at load; a flood is cut, and a real client reconnects with its full set
      const text = raw.toString();
      if (relay && text.includes('"feed"')) {
        const f = parseFeedSub(text);
        if (f) {
          const was = feedSubs.get(client)?.sub.on ?? false;
          feedSubs.set(client, { send, sub: f });
          if (f.on && !was) { // turned on: the current beat and every current mark, so the page is complete at once
            const beat = relay.beatNow(); if (beat) send(JSON.stringify({ t: "bt", ...beat }));
            void snapshot(++turn);
          } else if (!f.on) turn++;
          return;
        }
      }
      const m = parseClientMsg(text);
      if (!m) return;
      const markets = cfg.markets, unknown = pool && markets ? mintsOf(m.k.slice(0, MAX_KEYS_PER_CLIENT)).find((x) => !markets.has(x)) : undefined;
      queue = queue.then(() => (unknown ? markets!.listed(unknown).then(() => {}) : undefined)).then(() => take(m.k)).catch(() => {});
    });
    const take = (asked: string[]): void => {
      if (ws.readyState !== WebSocket.OPEN) return; // left while the list was read
      // a token without a market takes no place, pushes nobody out and is subscribed to nothing
      const listed = asked.filter((k) => { const mint = parseMintKey(k)?.mint; return !mint || !cfg.markets || cfg.markets.has(mint); });
      const keys = listed.slice(0, MAX_KEYS_PER_CLIENT);
      // before the subscription: it makes the key one the hub knows
      if (pool) keys.forEach((k) => { if (!isMintKey(k) || (!pool.knows(k) && !newMints.allow(who, Date.now()))) return; if (!pool.knows(k) && pool.full()) makeRoom(pool, client, who, keys.filter((x) => pool.knows(x))); pool.ensure(k); });
      hub.setSubscription(client, listed);
    };
    const gone = () => { hub.removeClient(client); feedSubs.delete(client); whoOf.delete(client); };
    ws.on("close", gone);
    ws.on("error", gone);
  });
  const flush = setInterval(() => hub.flush(), cfg.flushMs ?? FLUSH_MS);
  const hb = setInterval(() => hub.heartbeat(), HB_MS);
  const sweep = setInterval(() => pool?.sweep(hub.subscribedKeys()), 15_000);
  await new Promise<void>((r) => http.listen(cfg.port, cfg.host, r));
  const port = (http.address() as AddressInfo).port;
  log(`[live] listening ${cfg.host}:${port} sources=${JSON.stringify(cfg.sources)} stale=${STALE_MS}ms flush=${cfg.flushMs ?? FLUSH_MS}ms`);
  return {
    hub, http, port, relay,
    close: async () => { relay?.stop(); clearInterval(flush); clearInterval(hb); clearInterval(sweep); stopSources(); await pool?.stop(); for (const c of wss.clients) c.terminate(); await new Promise<void>((r) => wss.close(() => r())); await new Promise<void>((r) => http.close(() => r())); },
  };
}
export { POOL_SRC };
