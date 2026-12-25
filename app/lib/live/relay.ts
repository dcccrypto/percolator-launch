/**
 * The hub's reader of the indexer's push stream (`GET <indexer>/lean/stream`, server-sent events): ONE connection for every browser, whatever their number.
 * It keeps the newest mark of each market and the last beat, and hands rows, marks, beats and resets to `out`, which the live server fans out per client.
 * Reconnects with a backoff and resumes from the last row id, so no trade is missed or shown twice; rows missed beyond the indexer's replay arrive as a reset.
 * While it is not connected nothing is relayed, so browsers hear no beat and poll by themselves (lib/feed/limits.ts FEED_HEARD_MS).
 * Never an input to anything signed.
 */
import type { FeedBeat, FeedMarkRow } from "./protocol";

export interface RelayOut { beat(b: FeedBeat): void; marks(rows: FeedMarkRow[]): void; row(kind: "trade" | "market", row: Record<string, unknown>): void; reset(): void }
export interface RelayOpts { fetch?: typeof fetch; log?: (s: string) => void; retryMinMs?: number; retryMaxMs?: number }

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
  beat: FeedBeat | null = null;
  connected = false;
  stats = { events: 0, reconnects: 0 };
  private lastId = ""; private stopped = false; private abort: AbortController | null = null; private timer: ReturnType<typeof setTimeout> | null = null; private backoff: number;
  private readonly f: typeof fetch; private readonly log: (s: string) => void; private readonly min: number; private readonly max: number;

  constructor(private readonly base: string, private readonly out: RelayOut, o: RelayOpts = {}) {
    this.f = o.fetch ?? fetch; this.log = o.log ?? (() => {}); this.min = o.retryMinMs ?? 1_000; this.max = o.retryMaxMs ?? 30_000; this.backoff = this.min;
  }
  start(): void { this.stopped = false; void this.run(); }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; this.abort?.abort(); this.connected = false; }

  private async run(): Promise<void> {
    if (this.stopped) return;
    const url = `${this.base.replace(/\/+$/, "")}/lean/stream${this.lastId ? `?lastEventId=${encodeURIComponent(this.lastId)}` : ""}`;
    this.abort = new AbortController();
    try {
      const res = await this.f(url, { headers: { accept: "text/event-stream", ...(this.lastId ? { "last-event-id": this.lastId } : {}) }, signal: this.abort.signal });
      if (!res.ok || !res.body) throw new Error(`indexer stream HTTP ${res.status}`);
      this.connected = true; this.backoff = this.min;
      const p = new SseParser(), dec = new TextDecoder();
      const reader = res.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; for (const e of p.push(dec.decode(value, { stream: true }))) this.handle(e); }
    } catch (e) { if (!this.stopped) this.log(`[relay] ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
    this.connected = false; this.beat = null;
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
      case "beat": { const b: FeedBeat = { asOf: num(j.asOf) ?? 0, slot: num(j.slot), passAgeMs: num(j.passAgeMs), ws: j.ws === "up" || j.ws === "down" || j.ws === "off" ? j.ws : null }; this.beat = b; this.out.beat(b); return; }
      case "marks": {
        if (!Array.isArray(j.m)) return;
        const rows = (j.m as unknown[]).filter((x): x is [string, string, number | null] => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string" && /^\d+$/.test(x[1])).map((x) => [x[0], x[1], typeof x[2] === "number" && Number.isFinite(x[2]) ? x[2] : null] as FeedMarkRow);
        for (const r of rows) this.marks.set(r[0], r);
        if (rows.length) this.out.marks(rows);
        return;
      }
      case "trade": case "market": this.out.row(e.event, j); return;
      case "reset": this.out.reset(); return;
      case "hello": if (j.reset) this.out.reset(); return;
    }
  }
}
