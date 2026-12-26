/**
 * Browser side of the live price stream: ONE websocket for the whole page, a reference-counted subscription per key, and a small external store the hooks read.
 *
 * Rules this file enforces (tests: __tests__/lib/live-client.test.ts):
 *  - a price is `live` only while the server says its source is alive (frames carry ages, never clocks) AND a price has arrived since the stream was last not live.
 *    So a reconnect, a pause, or a source that came back never shows the price from before as a new one.
 *  - alive more than STALE_MS ago (no heartbeat, closed socket, source silent) = `stale`: grey within 2 s of the last sign of life, with the age in whole seconds.
 *  - a hidden tab sends an empty subscription at once (the server stops sending) and closes the socket after a minute; showing the tab resumes.
 *  - listeners hear at most one change per UI_MS, and only for keys whose snapshot really changed, so a page re-renders only where a price is drawn.
 * Nothing here is an input to an order. It never touches the chain price.
 */
import { HB_MS, PROTOCOL_VERSION, STALE_MS, parseServerMsg } from "./protocol";
import type { IndexerFeedEvent } from "@/lib/engine/indexer-feed";

export type LiveStatus = "live" | "stale" | "off";
export interface LiveState { status: LiveStatus; price: number | null; /** whole seconds since the stream was last heard alive; only when stale */ ageSec: number | null; src: string | null }
export const OFF_STATE: LiveState = Object.freeze({ status: "off", price: null, ageSec: null, src: null });

interface Key { listeners: Set<() => void>; price: number | null; src: string | null; aliveAt: number; needPx: boolean; snap: LiveState }
export interface ClientDeps {
  url: () => string;
  now?: () => number;
  WS?: typeof WebSocket;
  hidden?: () => boolean;
  uiMs?: () => number;
  setTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>; clearTimeout?: (h: ReturnType<typeof setTimeout>) => void;
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>; clearInterval?: (h: ReturnType<typeof setInterval>) => void;
  random?: () => number;
}

/** a reader of the indexer feed relayed over this socket (protocol.ts "feed" frames): `ev` gets rows, marks, beats, resets; `st` whether the feed runs on an open socket; after every new start but the first a reset comes first: rows sent meanwhile are not repeated here */
export interface FeedReader { ev: (e: IndexerFeedEvent) => void; st?: (open: boolean) => void; /** the server said it relays no indexer */ none?: () => void }

/** a socket that was open for less than this did not work: the wait before the next try keeps growing (every new start of the feed makes the page read its lists again) */
export const STABLE_MS = 10_000;

export class LiveClient {
  private feedReaders = new Set<FeedReader>();
  private feedFilter: { tr: string[]; mk: string[] } = { tr: [], mk: [] };
  private keys = new Map<string, Key>();
  private ws: WebSocket | null = null;
  private open = false;
  private backoff = 500; private openedAt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private idleClose: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNotify = 0;
  private changed = new Set<string>();
  private d: Required<ClientDeps>;
  stats = { frames: 0, px: 0, reconnects: 0 };
  /** what the server said it offers (hello): the pool rule of its token prices (0 = none said), and whether it relays the indexer (null = not said) */
  poolRule = 0; serverFeed: boolean | null = null;
  private serverReaders = new Set<() => void>();
  onServer(f: () => void): () => void { this.serverReaders.add(f); return () => { this.serverReaders.delete(f); }; }

  constructor(d: ClientDeps) {
    this.d = {
      now: Date.now, WS: typeof WebSocket !== "undefined" ? WebSocket : (undefined as unknown as typeof WebSocket), hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
      uiMs: () => 100, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t), setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (t) => clearInterval(t), random: Math.random, ...d,
    } as Required<ClientDeps>;
  }

  /** subscribe to one key; returns the unsubscribe */
  subscribe(key: string, onChange: () => void): () => void {
    let k = this.keys.get(key);
    if (!k) { k = { listeners: new Set(), price: null, src: null, aliveAt: 0, needPx: true, snap: OFF_STATE }; this.keys.set(key, k); }
    k.listeners.add(onChange);
    this.refreshWanted(); this.ensureConnected(); this.ensureTick();
    return () => {
      const x = this.keys.get(key); if (!x) return;
      x.listeners.delete(onChange);
      if (!x.listeners.size) this.keys.delete(key);
      this.refreshWanted();
      if (!this.keys.size) this.scheduleIdleClose();
    };
  }
  getSnapshot(key: string): LiveState { return this.keys.get(key)?.snap ?? OFF_STATE; }

  /** read the indexer feed over this socket (one socket for prices and the feed); returns the stop function. Nothing is sent while no url is configured. */
  feed(r: FeedReader): () => void {
    this.feedReaders.add(r);
    r.st?.(this.feedOn);
    this.sendFeed(); this.ensureConnected(); this.ensureTick();
    return () => { this.feedReaders.delete(r); this.sendFeed(); if (!this.keys.size && !this.feedReaders.size) this.scheduleIdleClose(); };
  }
  /** the traders (wallet and seat accounts) and markets whose trade rows this page wants (the server filters; marks and beats always come) */
  setFeedFilter(tr: readonly string[], mk: readonly string[]): void {
    const a = [...new Set(tr)].sort(), b = [...new Set(mk)].sort();
    if (a.join() === this.feedFilter.tr.join() && b.join() === this.feedFilter.mk.join()) return;
    this.feedFilter = { tr: a, mk: b }; this.sendFeed();
  }
  private feedOn = false;
  /** the feed ran before on this page / it was started again and the server has not answered yet */
  private feedRan = false; private missed = false;
  private setFeedOn(on: boolean): void { if (this.feedOn === on) return; this.feedOn = on; if (on) { this.missed = this.feedRan; this.feedRan = true; } this.feedOpen(on); }
  private sendFeed(): void {
    if (!this.ws || !this.open) return;
    const on = this.feedReaders.size > 0 && !this.d.hidden();
    if (!on && !this.feedOn) return; // never asked for the feed on this socket: nothing to switch off
    try { this.ws.send(JSON.stringify({ t: "feed", on, tr: this.feedFilter.tr, mk: this.feedFilter.mk })); } catch { /* close handler reconnects */ }
    this.setFeedOn(on);
  }
  private feedOpen(open: boolean): void { for (const r of [...this.feedReaders]) r.st?.(open); }
  private feedEmit(e: IndexerFeedEvent): void {
    if (!this.feedOn) return; // still under way when the feed was switched off
    // the first frame after a new start: the server has this page's filter again, so a list read from here on misses nothing
    if (this.missed) { this.missed = false; if (e.kind !== "reset") this.feedEmit({ kind: "reset" }); }
    for (const r of [...this.feedReaders]) { try { r.ev(e); } catch { /* a reader's bug must not stop the socket */ } }
  }

  /** the stream's URL became known (or changed): connect if somebody is waiting */
  poke(): void { this.ensureConnected(); this.recompute(); }

  /** visibility changed (the page wires document's event to this) */
  visibility(): void {
    if (this.d.hidden()) { this.sendSub([]); this.sendFeed(); this.scheduleIdleClose(60_000); }
    else { if (this.idleClose) { this.d.clearTimeout(this.idleClose); this.idleClose = null; } for (const k of this.keys.values()) { k.needPx = true; } this.sendFeed(); this.recompute(); this.ensureConnected(); this.ensureTick(); this.refreshWanted(); }
  }

  private wanted(): string[] { return [...this.keys.keys()]; }
  private sendSub(keys: string[]): void { if (this.ws && this.open) { try { this.ws.send(JSON.stringify({ t: "sub", k: keys })); } catch { /* close handler reconnects */ } } }
  private refreshWanted(): void { this.sendSub(this.d.hidden() ? [] : this.wanted()); }
  private scheduleIdleClose(ms = 10_000): void {
    if (this.idleClose) this.d.clearTimeout(this.idleClose);
    this.idleClose = this.d.setTimeout(() => { this.idleClose = null; if ((!this.keys.size && !this.feedReaders.size) || this.d.hidden()) this.close(); }, ms);
  }
  private close(): void {
    if (this.retry) { this.d.clearTimeout(this.retry); this.retry = null; }
    const w = this.ws; this.ws = null; this.open = false; this.setFeedOn(false);
    try { w?.close(); } catch { /* gone */ }
    if (this.tick) { this.d.clearInterval(this.tick); this.tick = null; }
    for (const k of this.keys.values()) k.needPx = true;
    this.recompute();
  }

  private ensureConnected(): void {
    if (this.ws || this.retry || (!this.keys.size && !this.feedReaders.size) || this.d.hidden()) return;
    const url = this.d.url();
    if (!url || !this.d.WS) return; // no stream configured: every key stays `off` and the page shows the chain's price
    let w: WebSocket;
    try { w = new this.d.WS(url); } catch { this.scheduleRetry(); return; }
    this.ws = w; this.ensureTick(); // close() stops the tick: it must run again whenever a socket is in use, or a silent drop after a long hide would never turn grey
    w.onopen = () => { if (this.ws !== w) return; this.open = true; this.openedAt = this.d.now(); this.refreshWanted(); this.sendFeed(); };
    w.onmessage = (e) => { if (this.ws === w) this.onFrame(String(e.data)); };
    const down = () => {
      if (this.ws !== w) return;
      if (this.open && this.d.now() - this.openedAt >= STABLE_MS) this.backoff = 500;
      this.ws = null; this.open = false; this.stats.reconnects++; this.setFeedOn(false);
      for (const k of this.keys.values()) k.needPx = true; // whatever comes after a drop must be a price received after it
      this.recompute(); this.scheduleRetry();
    };
    w.onclose = down; w.onerror = down;
  }
  private scheduleRetry(): void {
    if (this.retry || (!this.keys.size && !this.feedReaders.size)) return;
    const ms = this.backoff * (0.75 + this.d.random() * 0.5); this.backoff = Math.min(10_000, this.backoff * 2);
    this.retry = this.d.setTimeout(() => { this.retry = null; this.ensureConnected(); }, ms);
  }
  private ensureTick(): void { if (!this.tick) this.tick = this.d.setInterval(() => this.recompute(), 100); }

  private onFrame(raw: string): void {
    const m = parseServerMsg(raw); if (!m) return;
    const now = this.d.now(); this.stats.frames++;
    if (m.t === "hello") {
      if (m.v !== PROTOCOL_VERSION) { this.close(); return; }
      this.poolRule = m.rule ?? 0; this.serverFeed = m.feed ?? null;
      for (const f of [...this.serverReaders]) { try { f(); } catch { /* a reader's bug must not stop the socket */ } }
      if (m.feed === false) for (const r of [...this.feedReaders]) r.none?.();
      return;
    }
    if (m.t === "bt") { this.feedEmit({ kind: "beat", asOf: m.asOf, slot: m.slot, passAgeMs: m.passAgeMs, ws: m.ws, ...(m.dex ? { dex: m.dex } : {}) }); return; }
    if (m.t === "mk") { this.feedEmit({ kind: "marks", asOf: now, marks: m.d.map(([market, markE6, ageMs]) => ({ market, markE6, ageMs })) }); return; }
    if (m.t === "tr") { this.feedEmit({ kind: m.k, row: m.d }); return; }
    if (m.t === "rs") { this.feedEmit({ kind: "reset" }); return; }
    if (m.t === "px") {
      for (const [key, price, age, src] of m.d) {
        const k = this.keys.get(key); if (!k) continue;
        k.price = price; k.src = src; this.stats.px++;
        if (age <= STALE_MS) { k.aliveAt = Math.max(k.aliveAt, now); k.needPx = false; } // the server only publishes a price whose source is alive; an old one stays waiting
      }
    } else if (m.t === "hb") {
      for (const [key, age] of Object.entries(m.d)) { const k = this.keys.get(key); if (k && age >= 0 && age <= STALE_MS) k.aliveAt = Math.max(k.aliveAt, now - age); }
    }
    this.recompute();
  }

  private stateOf(k: Key, now: number): LiveState {
    if (!this.d.url()) return OFF_STATE;
    if (k.price === null) return OFF_STATE; // no live price has ever arrived: nothing to call paused, the page shows the chain's price
    const sinceAlive = now - k.aliveAt;
    if (this.open && !k.needPx && k.aliveAt > 0 && sinceAlive <= STALE_MS) return { status: "live", price: k.price, ageSec: null, src: k.src };
    if (sinceAlive > STALE_MS) k.needPx = true;
    return { status: "stale", price: k.price, ageSec: k.aliveAt ? Math.max(0, Math.floor(sinceAlive / 1000)) : null, src: k.src };
  }
  private recompute(): void {
    const now = this.d.now();
    for (const [key, k] of this.keys) {
      const s = this.stateOf(k, now), p = k.snap;
      if (s.status !== p.status || s.price !== p.price || s.ageSec !== p.ageSec || s.src !== p.src) { k.snap = s; this.changed.add(key); }
    }
    if (this.changed.size) this.queueNotify();
  }
  private queueNotify(): void {
    if (this.notifyTimer) return;
    const wait = Math.max(0, this.lastNotify + this.d.uiMs() - this.d.now());
    this.notifyTimer = this.d.setTimeout(() => {
      this.notifyTimer = null; this.lastNotify = this.d.now();
      const keys = [...this.changed]; this.changed.clear();
      for (const key of keys) for (const l of [...(this.keys.get(key)?.listeners ?? [])]) l();
    }, wait);
  }
}

let shared: LiveClient | null = null;
/** the page's one client (browser only) */
export function getLiveClient(urlOf: () => string): LiveClient {
  if (!shared) {
    shared = new LiveClient({ url: urlOf, uiMs: () => (typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches ? 200 : 100) });
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => shared?.visibility());
  }
  return shared;
}
export function __resetLiveClientForTest(): void { shared = null; }
