/**
 * The hub's reader of the indexer's push stream (`GET <indexer>/lean/stream`, server-sent events): ONE connection for every browser, whatever their number.
 * It keeps the newest mark of each market and the last beat, and hands rows, marks, beats and resets to `out`, which the live server fans out per client.
 * Reconnects with a backoff and resumes from the last row id, so no trade is missed or shown twice; rows missed beyond the indexer's replay arrive as a reset.
 * While it is not connected nothing is relayed and nothing is kept (marks from before an outage are not marks), so browsers hear no beat and poll by themselves (lib/feed/limits.ts FEED_HEARD_MS).
 * Never an input to anything signed.
 */
import type { FeedBeat, FeedMarkRow } from "./protocol";

/** as long as a page believes a beat (lib/feed/limits.ts FEED_HEARD_MS; feed-beat.test.ts holds the two together) */
export const BEAT_HEARD_MS = 12_000;
export interface RelayOut { beat(b: FeedBeat): void; marks(rows: FeedMarkRow[]): void; row(kind: "trade" | "market", row: Record<string, unknown>): void; reset(): void }
export interface RelayOpts {
  fetch?: typeof fetch; log?: (s: string) => void; retryMinMs?: number; retryMaxMs?: number;
  /** which deployment (dex) the indexer serves; asked again on every connection, sent with every beat (see dexOf) */
  identify?: () => Promise<string | null>;
}
/** the indexer beats every 5 s: a connection that has said nothing for this long is dead, whatever the socket says */
export const IDLE_MS = 20_000;

/** the deployment an indexer serves, by its own records: every portfolio it lists was opened under that dex. null = it cannot say (a new database) */
export async function dexOf(base: string, f: typeof fetch = fetch): Promise<string | null> {
  const r = await f(`${base.replace(/\/+$/, "")}/lean/events?kind=portfolio_open&limit=1`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`indexer events HTTP ${r.status}`);
  const dex = ((await r.json()) as { events?: { detail?: { dex?: unknown } }[] })?.events?.[0]?.detail?.dex;
  return typeof dex === "string" && dex ? dex : null;
}

/** one parsed server-sent event */
export interface SseEvent { event: string; id?: string; data: string }
/** incremental SSE parser: feed it text chunks, it returns the complete events */
export class SseParser {
  private buf = "";
  push(chunk: string): SseEvent[] {
    this.buf += chunk.replace(/\r\n/g, "\n");
    const out: SseEvent[] = [];
    for (let i = this.buf.indexOf("\n\n"); i >= 0; i = this.buf.indexOf("\n\n")) {
      const block = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2);
      let event = "message", id: string | undefined; const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith(":") || !line) continue;
        const c = line.indexOf(":"), k = c < 0 ? line : line.slice(0, c), v = c < 0 ? "" : line.slice(c + 1).replace(/^ /, "");
        if (k === "event") event = v; else if (k === "id") id = v; else if (k === "data") data.push(v);
      }
      if (data.length) out.push({ event, id, data: data.join("\n") });
    }
    if (this.buf.length > 1_000_000) this.buf = ""; // a runaway block without a blank line is dropped
    return out;
  }
}

export class IndexerRelay {
  readonly marks = new Map<string, FeedMarkRow>();
  private readonly heardAt = new Map<string, number>();
  private dex: string | null = null; private asked = false; private dexTimer: ReturnType<typeof setTimeout> | null = null; private dexWait = 0;
  beat: FeedBeat | null = null; private beatAt = 0;
  /** the last beat for a browser that comes now, as old as it is; null when the indexer has been silent for longer than a page would believe it */
  beatNow(): FeedBeat | null { const held = Date.now() - this.beatAt, b = this.beat; return !b || held > BEAT_HEARD_MS ? null : { ...b, passAgeMs: b.passAgeMs === null ? null : b.passAgeMs + Math.max(0, held) }; }
  connected = false;
  stats = { events: 0, reconnects: 0 };
  private lastId = ""; private stopped = false; private abort: AbortController | null = null; private timer: ReturnType<typeof setTimeout> | null = null; private backoff: number;
  private readonly f: typeof fetch; private readonly log: (s: string) => void; private readonly min: number; private readonly max: number;

  constructor(private readonly base: string, private readonly out: RelayOut, private readonly o: RelayOpts = {}) {
    this.f = o.fetch ?? fetch; this.log = o.log ?? (() => {}); this.min = o.retryMinMs ?? 1_000; this.max = o.retryMaxMs ?? 30_000; this.backoff = this.min;
  }
  start(): void { this.stopped = false; void this.run(); }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; this.abort?.abort(); this.forget(); }
  /** the newest mark of a market with its age NOW: the age it came with plus the time it was held here */
  mark(market: string): FeedMarkRow | null { const r = this.marks.get(market); return r ? [r[0], r[1], r[2] === null ? null : r[2] + Math.max(0, Date.now() - (this.heardAt.get(market) ?? Date.now()))] : null; }
  private forget(): void { this.connected = false; this.beat = null; this.marks.clear(); this.heardAt.clear(); this.dex = null; this.asked = false; this.dexWait = 0; if (this.dexTimer) clearTimeout(this.dexTimer); this.dexTimer = null; }
  private askDex(): void {
    if (this.asked || !this.o.identify) return; this.asked = true; const conn = this.abort;
    // an indexer that has just come back may refuse the question for a moment, and no page counts the feed as live until it is answered: ask again soon, then less often
    const again = () => { if (this.abort === conn && this.connected) { this.dexWait = Math.min(this.max, this.dexWait * 2 || this.min / 2); this.dexTimer = setTimeout(() => { this.asked = false; this.askDex(); }, this.dexWait); } };
    this.o.identify().then((d) => { if (this.abort !== conn || !this.connected) return; this.dex = d; if (d && this.beat) { this.beat = { ...this.beat, dex: d }; const now = this.beatNow(); if (now) this.out.beat(now); } if (d === null) { this.log("[relay] the indexer cannot say which deployment it serves (LIVE_INDEXER_DEX names it): pages do not count this feed as live"); again(); } }, (e) => { this.log(`[relay] which deployment? ${String((e as Error)?.message ?? e).slice(0, 120)}`); again(); });
  }

  private async run(): Promise<void> {
    if (this.stopped) return;
    const url = `${this.base.replace(/\/+$/, "")}/lean/stream${this.lastId ? `?lastEventId=${encodeURIComponent(this.lastId)}` : ""}`;
    const abort = new AbortController(); this.abort = abort;
    let idle: ReturnType<typeof setTimeout> | null = null;
    const alive = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => abort.abort(new Error(`silent for ${IDLE_MS / 1000} s`)), IDLE_MS); };
    try {
      alive();
      const res = await this.f(url, { headers: { accept: "text/event-stream", ...(this.lastId ? { "last-event-id": this.lastId } : {}) }, signal: abort.signal });
      if (!res.ok || !res.body) throw new Error(`indexer stream HTTP ${res.status}`);
      this.connected = true; this.backoff = this.min; this.askDex();
      const p = new SseParser(), dec = new TextDecoder();
      const reader = res.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; alive(); for (const e of p.push(dec.decode(value, { stream: true }))) this.handle(e); }
    } catch (e) { if (!this.stopped) this.log(`[relay] ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
    if (idle) clearTimeout(idle);
    if (this.abort === abort) this.forget();
    if (this.stopped) return;
    this.stats.reconnects++;
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, this.backoff); this.backoff = Math.min(this.max, this.backoff * 2);
  }

  private handle(e: SseEvent): void {
    this.stats.events++;
    if (e.id) this.lastId = e.id;
    let j: any; try { j = JSON.parse(e.data); } catch { return; }
    if (!j || typeof j !== "object") return;
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    switch (e.event) {
      case "beat": { const b: FeedBeat = { asOf: num(j.asOf) ?? 0, slot: num(j.slot), passAgeMs: num(j.passAgeMs), ws: j.ws === "up" || j.ws === "down" || j.ws === "off" ? j.ws : null }; const dex = typeof j.dex === "string" && j.dex ? j.dex : this.dex; if (dex) b.dex = dex; this.beat = b; this.beatAt = Date.now(); this.out.beat(b); return; }
      case "marks": {
        if (!Array.isArray(j.m)) return;
        const rows = (j.m as unknown[]).filter((x): x is [string, string | null, number | null] => Array.isArray(x) && typeof x[0] === "string" && (x[1] === null || (typeof x[1] === "string" && /^\d+$/.test(x[1])))).map((x) => [x[0], x[1], typeof x[2] === "number" && Number.isFinite(x[2]) ? x[2] : null] as FeedMarkRow);
        const t = Date.now();
        for (const r of rows) { if (r[1] === null) { this.marks.delete(r[0]); this.heardAt.delete(r[0]); } else { this.marks.set(r[0], r); this.heardAt.set(r[0], t); } }
        if (rows.length) this.out.marks(rows);
        return;
      }
      case "trade": case "market": this.out.row(e.event, j); return;
      case "reset": this.out.reset(); return;
      case "hello": if (j.reset) this.out.reset(); return;
    }
  }
}
