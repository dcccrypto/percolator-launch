/**
 * Exchange sources for the majors: one reconnecting websocket per exchange, public market data, no key.
 * Each adapter says how to subscribe and how to read a price out of a message; everything else (reconnect, ping, hub calls) is shared.
 * The hub is told `reset(source)` on every disconnect, so a price from before the drop is never served as current after it.
 */
import WebSocket from "ws";
import type { PriceHub } from "../hub";

export type Sym = "BTC" | "ETH" | "SOL";
export interface Tick { sym: Sym; price: number; at?: number }
export interface Adapter {
  id: string;
  url: string;
  /** messages to send after open, for these symbols */
  subscribe(syms: readonly Sym[]): unknown[];
  /** zero or more ticks out of one message */
  parse(msg: unknown): Tick[];
}
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
const num = (x: unknown): number => (typeof x === "string" || typeof x === "number" ? Number(x) : NaN);

export const coinbase: Adapter = {
  id: "coinbase", url: "wss://ws-feed.exchange.coinbase.com",
  subscribe: (syms) => [{ type: "subscribe", product_ids: syms.map((s) => `${s}-USD`), channels: ["ticker"] }],
  parse(m) {
    if (!isObj(m) || m.type !== "ticker" || typeof m.product_id !== "string") return [];
    const sym = m.product_id.replace(/-USD$/, "") as Sym, price = num(m.price), at = typeof m.time === "string" ? Date.parse(m.time) : NaN;
    return Number.isFinite(price) ? [{ sym, price, at: Number.isFinite(at) ? at : undefined }] : [];
  },
};
export const kraken: Adapter = {
  id: "kraken", url: "wss://ws.kraken.com/v2",
  subscribe: (syms) => [{ method: "subscribe", params: { channel: "ticker", symbol: syms.map((s) => `${s}/USD`) } }],
  parse(m) {
    if (!isObj(m) || m.channel !== "ticker" || !Array.isArray(m.data)) return [];
    return m.data.flatMap((d): Tick[] => { if (!isObj(d) || typeof d.symbol !== "string") return []; const price = num(d.last); return Number.isFinite(price) ? [{ sym: d.symbol.replace("/USD", "") as Sym, price }] : []; });
  },
};
/** OKX and Binance quote USDT: a few basis points from USD. They are for failover or by choice (LIVE_SOURCES), never the default. */
export const okx: Adapter = {
  id: "okx", url: "wss://ws.okx.com:8443/ws/v5/public",
  subscribe: (syms) => [{ op: "subscribe", args: syms.map((s) => ({ channel: "tickers", instId: `${s}-USDT` })) }],
  parse(m) {
    if (!isObj(m) || !Array.isArray(m.data) || !isObj(m.arg) || m.arg.channel !== "tickers") return [];
    // the middle of the best bid and ask (it moves with every quote, not only with a trade); the last trade when the book side is missing
    return m.data.flatMap((d): Tick[] => {
      if (!isObj(d) || typeof d.instId !== "string") return [];
      const bid = num(d.bidPx), ask = num(d.askPx), price = bid > 0 && ask > 0 ? (bid + ask) / 2 : num(d.last), at = num(d.ts);
      return Number.isFinite(price) ? [{ sym: d.instId.replace("-USDT", "") as Sym, price, at: Number.isFinite(at) ? at : undefined }] : [];
    });
  },
};
export const binance: Adapter = {
  id: "binance", url: "wss://stream.binance.com:9443/stream",
  subscribe: (syms) => [{ method: "SUBSCRIBE", params: syms.map((s) => `${s.toLowerCase()}usdt@bookTicker`), id: 1 }],
  parse(m) {
    if (!isObj(m) || !isObj(m.data) || typeof m.data.s !== "string") return [];
    const bid = num(m.data.b), ask = num(m.data.a);
    return Number.isFinite(bid) && Number.isFinite(ask) ? [{ sym: m.data.s.replace("USDT", "") as Sym, price: (bid + ask) / 2 }] : [];
  },
};
export const ADAPTERS: Record<string, Adapter> = { coinbase, kraken, okx, binance };

export interface ExchangeOptions { adapter: Adapter; syms: readonly Sym[]; hub: PriceHub; pingMs?: number; silentMs?: number; log?: (s: string) => void; WS?: typeof WebSocket }
/** Connects, keeps connected (backoff 0.5 s .. 8 s), and feeds the hub. Returns stop(). */
export function startExchange(o: ExchangeOptions): () => void {
  const { adapter, syms, hub } = o, WS = o.WS ?? WebSocket, pingMs = o.pingMs ?? 500, silentMs = o.silentMs ?? 5_000, log = o.log ?? (() => {});
  let ws: WebSocket | null = null, stopped = false, backoff = 500, timer: ReturnType<typeof setTimeout> | null = null, ping: ReturnType<typeof setInterval> | null = null, lastMsg = 0;
  const want = new Set<string>(syms);
  const connect = () => {
    if (stopped) return;
    const sock = (ws = new WS(adapter.url));
    sock.on("open", () => { backoff = 500; lastMsg = Date.now(); for (const m of adapter.subscribe(syms)) sock.send(JSON.stringify(m)); });
    sock.on("message", (raw: WebSocket.RawData) => {
      lastMsg = Date.now();
      let j: unknown; try { j = JSON.parse(raw.toString()); } catch { return; }
      for (const t of adapter.parse(j)) if (want.has(t.sym)) hub.update(t.sym, adapter.id, t.price, t.at);
    });
    sock.on("pong", () => { lastMsg = Date.now(); hub.aliveSource(adapter.id); });
    const down = (why: string) => {
      if (ws !== sock) return; ws = null;
      if (ping) { clearInterval(ping); ping = null; }
      hub.reset(adapter.id); log(`[live] ${adapter.id} down: ${why}`);
      try { sock.terminate(); } catch { /* already closed */ }
      if (!stopped) { timer = setTimeout(connect, backoff); backoff = Math.min(8_000, backoff * 2); }
    };
    sock.on("close", (c) => down(`closed ${c}`));
    sock.on("error", (e) => down(String(e.message ?? e)));
    sock.on("unexpected-response", (_q, r) => down(`HTTP ${r.statusCode}`));
    if (ping) clearInterval(ping);
    ping = setInterval(() => {
      if (sock.readyState !== WS.OPEN) return;
      if (Date.now() - lastMsg > silentMs) { down("silent"); return; }
      try { sock.ping(); } catch { /* the close handler runs */ }
    }, pingMs);
  };
  connect();
  return () => { stopped = true; if (timer) clearTimeout(timer); if (ping) clearInterval(ping); try { ws?.terminate(); } catch { /* done */ } };
}
