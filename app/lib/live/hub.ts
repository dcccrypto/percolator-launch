/**
 * The hub: sources push prices in, the hub chooses one source per key and fans the result out to clients. Pure (clock injected), no sockets.
 *
 * One source per key is PUBLISHED at a time: the first in that key's order that was heard alive within STALE_MS and has a price. A source switch
 * publishes the new source's price at once. A key whose every source is quiet is not published, and its heartbeat age grows, which turns the page grey.
 * "Alive" means: a price arrived (and, when the source gives an event time, that time is not older than STALE_MS: a stream that delivers old trades is lagging, not alive),
 * or the source's connection answered a ping. A calm market sends no trades and is still alive.
 */
import { FLUSH_MS, MAX_KEYS_PER_CLIENT, STALE_MS, type ServerMsg } from "./protocol";

interface SrcState { price: number | null; eventAt: number; aliveAt: number }
interface KeyState { order: string[]; src: Map<string, SrcState>; published: { src: string; price: number; eventAt: number } | null; dirty: boolean }
export interface HubClient { id: number; send: (frame: string) => boolean; keys: Set<string> }
export interface HubOptions { now?: () => number; staleMs?: number; maxKeysPerClient?: number; /** what this server offers, told to every client (protocol.ts hello) */ offers?: { rule?: number; feed?: boolean } }

export class PriceHub {
  private keys = new Map<string, KeyState>();
  private clients = new Set<HubClient>();
  private now: () => number;
  private staleMs: number;
  private maxKeys: number;
  private nextId = 1;
  private offers: { rule?: number; feed?: boolean };
  stats = { px: 0, hb: 0, bytes: 0, dropped: 0, switches: 0 };

  constructor(o: HubOptions = {}) { this.offers = o.offers ?? {}; this.now = o.now ?? Date.now; this.staleMs = o.staleMs ?? STALE_MS; this.maxKeys = o.maxKeysPerClient ?? MAX_KEYS_PER_CLIENT; }

  /** the sources a key may use, best first */
  setOrder(key: string, order: string[]): void { this.state(key).order = [...order]; this.state(key).dirty = true; }
  hasKey(key: string): boolean { return this.keys.has(key); }
  /** forget a key (its pool is no longer watched); clients that still list it simply get nothing for it */
  removeKey(key: string): void { this.keys.delete(key); }
  private state(key: string): KeyState {
    let s = this.keys.get(key);
    if (!s) { s = { order: [], src: new Map(), published: null, dirty: false }; this.keys.set(key, s); }
    return s;
  }
  private srcState(k: KeyState, src: string): SrcState {
    let s = k.src.get(src);
    if (!s) { s = { price: null, eventAt: 0, aliveAt: 0 }; k.src.set(src, s); }
    return s;
  }

  /** a price from `src`. `eventAt` = when it happened at the source (ms); omitted = now */
  update(key: string, src: string, price: number, eventAt?: number): void {
    if (!Number.isFinite(price) || price <= 0) return;
    const k = this.state(key), s = this.srcState(k, src), now = this.now();
    const at = eventAt !== undefined && Number.isFinite(eventAt) ? Math.min(eventAt, now) : now;
    if (at < s.eventAt) return; // out of order
    s.price = price; s.eventAt = at;
    if (now - at <= this.staleMs) s.aliveAt = now; // an old trade delivered late is a lagging stream, not a live one
    k.dirty = true;
  }
  /** the source's connection for this key answered (ping/pong or a heartbeat) */
  alive(key: string, src: string, eventAt?: number): void {
    const k = this.state(key), now = this.now();
    if (eventAt !== undefined && now - eventAt > this.staleMs) return;
    this.srcState(k, src).aliveAt = now; k.dirty = true;
  }
  /** the source's connection dropped: what it last said is no longer current, so nothing from it is published until it says something new */
  reset(src: string): void { for (const k of this.keys.values()) { const s = k.src.get(src); if (s) { s.price = null; s.aliveAt = 0; s.eventAt = 0; } k.dirty = true; } }
  /** `src` is there but has no price for this key any more (its pool ran dry or was closed): the last one must not stay up */
  clear(key: string, src: string): void { const k = this.keys.get(key), s = k?.src.get(src); if (k && s) { s.price = null; s.eventAt = 0; k.dirty = true; } }
  /** every key that lists `src` */
  aliveSource(src: string): void { for (const key of this.keys.keys()) if (this.keys.get(key)!.order.includes(src)) this.alive(key, src); }

  private choose(k: KeyState): { src: string; s: SrcState } | null {
    const now = this.now();
    for (const src of k.order) { const s = k.src.get(src); if (s && s.price !== null && now - s.aliveAt <= this.staleMs) return { src, s }; }
    return null;
  }
  /** ms since the key's chosen source was heard alive; -1 = no source holds a fresh price */
  aliveAge(key: string): number {
    const k = this.keys.get(key); if (!k) return -1;
    // only a source that holds a price counts: a source that reconnected (price cleared) and answers pings must not make a key look alive
    const c = this.choose(k);
    return c ? this.now() - c.s.aliveAt : -1;
  }
  /** the published price now (null = none, or none fresh) */
  current(key: string): { price: number; ageMs: number; src: string } | null {
    const k = this.keys.get(key); if (!k) return null;
    const c = this.choose(k); if (!c) return null;
    return { price: c.s.price!, ageMs: Math.max(0, this.now() - c.s.eventAt), src: c.src };
  }

  addClient(send: (frame: string) => boolean): HubClient {
    const c: HubClient = { id: this.nextId++, send, keys: new Set() };
    this.clients.add(c);
    this.out(c, { t: "hello", now: this.now(), v: 1, ...this.offers });
    return c;
  }
  removeClient(c: HubClient): void { this.clients.delete(c); }
  clientCount(): number { return this.clients.size; }
  /** every key some client wants now */
  subscribedKeys(): Set<string> { const o = new Set<string>(); for (const c of this.clients) for (const k of c.keys) o.add(k); return o; }
  /** the client's full wanted set. Keys the hub has no source for are refused; the rest are sent their current price at once (with its true age) */
  setSubscription(c: HubClient, keys: string[]): void {
    const want = new Set<string>(), bad: string[] = [];
    for (const key of keys) { if (!this.keys.get(key)?.order.length) bad.push(key); else if (want.size < this.maxKeys) want.add(key); else bad.push(key); }
    const added = [...want].filter((x) => !c.keys.has(x));
    c.keys = want;
    if (bad.length) this.out(c, { t: "err", r: `no source for ${bad.slice(0, 4).join(",")}` });
    const d: [string, number, number, string][] = [];
    for (const key of added) { const cur = this.current(key); if (cur) d.push([key, cur.price, Math.round(cur.ageMs), cur.src]); }
    if (d.length) this.out(c, { t: "px", d });
    if (want.size) this.sendHb(c);
  }

  private out(c: HubClient, m: ServerMsg): void { const f = JSON.stringify(m); if (c.send(f)) this.stats.bytes += f.length; else this.stats.dropped++; }
  private sendHb(c: HubClient): void { const d: Record<string, number> = {}; for (const key of c.keys) d[key] = Math.round(this.aliveAge(key)); this.out(c, { t: "hb", d }); this.stats.hb++; }

  /** call every FLUSH_MS: publishes the keys that moved (one frame per client) */
  flush(): void {
    const now = this.now(), frag = new Map<string, string>();
    for (const [key, k] of this.keys) {
      k.dirty = false;
      const c = this.choose(k);
      if (!c) { k.published = null; continue; } // nothing fresh: when a source returns, its price is published even if it equals the old one
      const p = k.published;
      if (p && p.src === c.src && p.price === c.s.price) continue;
      if (p && p.src !== c.src) this.stats.switches++;
      k.published = { src: c.src, price: c.s.price!, eventAt: c.s.eventAt };
      frag.set(key, JSON.stringify([key, c.s.price, Math.round(Math.max(0, now - c.s.eventAt)), c.src]));
    }
    if (!frag.size) return;
    for (const cl of this.clients) {
      const parts: string[] = [];
      for (const key of cl.keys) { const f = frag.get(key); if (f) parts.push(f); }
      if (!parts.length) continue;
      const frame = `{"t":"px","d":[${parts.join(",")}]}`;
      if (cl.send(frame)) { this.stats.bytes += frame.length; this.stats.px += parts.length; } else this.stats.dropped++;
    }
  }
  /** call every HB_MS: a heartbeat to every client that has keys */
  heartbeat(): void { for (const c of this.clients) if (c.keys.size) this.sendHb(c); }
}

export { FLUSH_MS };
