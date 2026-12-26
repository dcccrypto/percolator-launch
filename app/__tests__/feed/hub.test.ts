// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket as WS } from "ws";
import { FEED_MAX_FILTER, parseFeedSub, parseServerMsg } from "@/lib/live/protocol";
import { IDLE_MS, IndexerRelay, SseParser, dexOf } from "@/lib/live/relay";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { LiveClient } from "@/lib/live/client";
import type { IndexerFeedEvent } from "@/lib/engine/indexer-feed";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (event: string, data: unknown, id?: string) => `event: ${event}\n${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`;

describe("protocol: feed frames", () => {
  it("the feed subscription is bounded and deduplicated; junk is refused", () => {
    expect(parseFeedSub(JSON.stringify({ t: "feed", on: true, tr: ["a", "a", "b"], mk: ["m"] }))).toEqual({ on: true, tr: ["a", "b"], mk: ["m"] });
    const many = parseFeedSub(JSON.stringify({ t: "feed", on: true, tr: Array.from({ length: 20 }, (_, i) => `t${i}`), mk: [] }))!;
    expect(many.tr).toHaveLength(FEED_MAX_FILTER);
    expect(parseFeedSub(JSON.stringify({ t: "feed", on: true, tr: ["x".repeat(65), 5, ""] }))).toEqual({ on: true, tr: [], mk: [] });
    for (const bad of ["junk", "{}", JSON.stringify({ t: "feed" }), JSON.stringify({ t: "feed", on: "yes" }), JSON.stringify({ t: "sub", k: [] }), "x".repeat(5000)]) expect(parseFeedSub(bad)).toBeNull();
  });
  it("server frames parse; garbage inside them is dropped; the price frames are unchanged", () => {
    expect(parseServerMsg(JSON.stringify({ t: "bt", asOf: 5, slot: 9, passAgeMs: 100, ws: "up" }))).toEqual({ t: "bt", asOf: 5, slot: 9, passAgeMs: 100, ws: "up" });
    expect(parseServerMsg(JSON.stringify({ t: "bt", asOf: 5, slot: -1, passAgeMs: "x", ws: "maybe" }))).toEqual({ t: "bt", asOf: 5, slot: null, passAgeMs: null, ws: null });
    expect(parseServerMsg(JSON.stringify({ t: "mk", d: [["M", "123", 4], ["N", "9", null], ["Z", null, null], ["bad", "1.5", 1], ["x", 5, 1], "no"] }))).toEqual({ t: "mk", d: [["M", "123", 4], ["N", "9", null], ["Z", null, null]] });
    expect(parseServerMsg(JSON.stringify({ t: "tr", k: "trade", d: { a: 1 } }))).toEqual({ t: "tr", k: "trade", d: { a: 1 } });
    expect(parseServerMsg(JSON.stringify({ t: "tr", k: "other", d: {} }))).toBeNull(); expect(parseServerMsg(JSON.stringify({ t: "tr", k: "trade", d: [] }))).toBeNull();
    expect(parseServerMsg(JSON.stringify({ t: "rs" }))).toEqual({ t: "rs" });
    expect(parseServerMsg(JSON.stringify({ t: "px", d: [["BTC", 5, 1, "x"]] }))).toEqual({ t: "px", d: [["BTC", 5, 1, "x"]] });
  });
});

describe("SseParser", () => {
  it("events split anywhere across chunks, CRLF, comments and multi-line data", () => {
    const p = new SseParser(), text = `retry: 1000\n\n: hb\n\nevent: trade\r\nid: 5.1\r\ndata: {"a":\r\ndata: 1}\r\n\r\n` + sse("beat", { x: 1 });
    const whole = new SseParser().push(text);
    const out: ReturnType<SseParser["push"]> = []; for (let i = 0; i < text.length; i += 7) out.push(...p.push(text.slice(i, i + 7)));
    expect(out).toEqual(whole); expect(whole.map((e) => [e.event, e.id])).toEqual([["trade", "5.1"], ["beat", undefined]]); expect(whole[0].data).toBe('{"a":\n1}');
  });
});

/** a fetch whose body the test writes to */
function feedFetch() {
  const calls: { url: string; headers: Record<string, string> }[] = []; let ctl!: ReadableStreamDefaultController<Uint8Array>; const enc = new TextEncoder();
  const f = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
    return { ok: true, status: 200, body: new ReadableStream<Uint8Array>({ start(c) { ctl = c; init.signal?.addEventListener("abort", () => { try { c.error(new Error("aborted")); } catch { /* closed */ } }); } }) } as unknown as Response;
  });
  return { f: f as unknown as typeof fetch, calls, write: (s: string) => ctl.enqueue(enc.encode(s)), end: () => ctl.close() };
}

describe("IndexerRelay", () => {
  it("forwards beats, marks, rows and resets; keeps the newest mark; after the stream ends it comes back with the last id and a backoff", async () => {
    const fx = feedFetch(), got: string[] = [];
    const r = new IndexerRelay("http://idx/", { beat: (b) => got.push(`beat:${b.slot}:${b.ws}`), marks: (m) => got.push(`marks:${m.map((x) => x.join("/")).join(",")}`), row: (k, row) => got.push(`${k}:${row.n}`), reset: () => got.push("reset") }, { fetch: fx.f, retryMinMs: 20, retryMaxMs: 40 });
    r.start(); await sleep(20);
    expect(fx.calls[0].url).toBe("http://idx/lean/stream");
    fx.write(sse("hello", { id: "1.1" }, "1.1") + sse("beat", { asOf: 1, slot: 7, passAgeMs: 5, ws: "up" }) + sse("marks", { asOf: 1, m: [["A", "10", 3], ["B", "x", 1], ["C", "5", null], ["D", null, null]] }) + sse("trade", { n: 1 }, "2.1") + sse("market", { n: 2 }, "2.2") + sse("reset", { why: "far" }, "9.9"));
    await sleep(30);
    expect(got).toEqual(["beat:7:up", "marks:A/10/3,C/5/,D//", "trade:1", "market:2", "reset"]);
    expect(r.marks.get("A")).toEqual(["A", "10", 3]); expect(r.connected).toBe(true); expect(r.beat?.slot).toBe(7);
    fx.end(); await sleep(5);
    expect(r.connected).toBe(false); expect(r.beat).toBeNull(); expect(r.marks.size).toBe(0); // nothing is relayed, and no stale beat is kept, while it is not connected
    await sleep(60);
    expect(fx.calls.length).toBeGreaterThanOrEqual(2); expect(fx.calls[1].headers["last-event-id"]).toBe("9.9"); expect(fx.calls[1].url).toContain("lastEventId=9.9");
    r.stop();
  });
  it("a connection that stays silent is given up (the socket may be half open)", async () => {
    vi.useFakeTimers(); try {
      const fx = feedFetch(), r = new IndexerRelay("http://idx", { beat() {}, marks() {}, row() {}, reset() {} }, { fetch: fx.f, retryMinMs: 20 }); r.start(); await vi.advanceTimersByTimeAsync(10);
      fx.write(sse("beat", { asOf: 1, slot: 7, passAgeMs: 5, ws: "up" })); await vi.advanceTimersByTimeAsync(IDLE_MS - 1_000); expect(r.connected).toBe(true);
      await vi.advanceTimersByTimeAsync(1_100); expect(fx.calls).toHaveLength(2); r.stop();
    } finally { vi.useRealTimers(); }
  });
  it("every beat names the deployment the indexer serves, asked from its own records on each connection", async () => {
    const f = (async (u: string) => ({ ok: true, json: async () => ({ events: u.includes("full") ? [{ detail: { dex: "D1" } }] : [] }) })) as unknown as typeof fetch;
    expect(await dexOf("http://full/", f)).toBe("D1"); expect(await dexOf("http://new", f)).toBeNull();
    const fx = feedFetch(), got: unknown[] = []; let asked = 0;
    const r = new IndexerRelay("http://idx", { beat: (b) => got.push(b.dex), marks() {}, row() {}, reset() {} }, { fetch: fx.f, retryMinMs: 10, identify: async () => `D${++asked}` });
    r.start(); await sleep(20); fx.write(sse("beat", { ws: "up" })); await sleep(20); fx.end(); await sleep(50); fx.write(sse("beat", { ws: "up" })); await sleep(20);
    expect(got).toEqual(["D1", "D2"]); r.stop();
  });
  it("a refused connection is retried and is never reported as connected", async () => {
    let n = 0; const f = (async () => { n++; return { ok: false, status: 503, body: null } as unknown as Response; }) as unknown as typeof fetch;
    const r = new IndexerRelay("http://idx", { beat() {}, marks() {}, row() {}, reset() {} }, { fetch: f, retryMinMs: 10, retryMaxMs: 20 });
    r.start(); await sleep(80); expect(n).toBeGreaterThanOrEqual(2); expect(r.connected).toBe(false); r.stop();
  });
});

let servers: LiveServer[] = []; const socks: WS[] = [];
afterEach(async () => { for (const w of socks.splice(0)) w.terminate(); for (const s of servers) await s.close(); servers = []; });
const connect = (s: LiveServer) => new Promise<{ ws: WS; got: any[] }>((res) => { const ws = new WS(`ws://127.0.0.1:${s.port}`); socks.push(ws); const got: any[] = []; ws.on("message", (d) => got.push(JSON.parse(d.toString()))); ws.on("open", () => res({ ws, got })); });

describe("the live server relays the indexer feed over the one socket", () => {
  it("one indexer connection for any number of browsers; each gets the beat and marks, and only the trade rows of its traders or markets", async () => {
    const fx = feedFetch();
    const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: { BTC: ["x"] }, startSources: () => () => {}, indexerUrl: "http://idx", relayFetch: fx.f }); servers.push(s);
    await sleep(30);
    fx.write(sse("beat", { asOf: 1, slot: 7, passAgeMs: 5, ws: "up" }) + sse("marks", { asOf: 1, m: [["A", "10", 3]] }));
    await sleep(30);
    const a = await connect(s), b = await connect(s), c = await connect(s), off = await connect(s);
    a.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["alice"], mk: [] }));
    b.ws.send(JSON.stringify({ t: "feed", on: true, tr: [], mk: ["MKT2"] }));
    c.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["carol"], mk: [] }));
    await sleep(60);
    for (const x of [a, b, c]) { expect(x.got.find((m) => m.t === "bt")).toMatchObject({ slot: 7, ws: "up" }); const [mk] = x.got.find((m) => m.t === "mk")!.d; expect(mk.slice(0, 2)).toEqual(["A", "10"]); expect(mk[2]).toBeGreaterThanOrEqual(3 + 25); /* the time it was held here counts */ } // a client that turns the feed on is complete at once
    expect(off.got.some((m) => m.t === "bt" || m.t === "mk")).toBe(false); // never turned on: no feed frames
    fx.write(sse("trade", { trader: "alice", slab_address: "MKT1", n: 1 }, "1.0") + sse("trade", { trader: "bob", slab_address: "MKT2", n: 2 }, "2.0") + sse("trade", { trader: "dave", slab_address: "MKT9", n: 3 }, "3.0") + sse("market", { n: 4 }, "3.1") + sse("beat", { asOf: 2, slot: 8, passAgeMs: 6, ws: "up" }));
    await sleep(60);
    const rows = (x: { got: any[] }) => x.got.filter((m) => m.t === "tr").map((m) => `${m.k}:${m.d.n}`);
    expect(rows(a)).toEqual(["trade:1", "market:4"]); expect(rows(b)).toEqual(["trade:2", "market:4"]); expect(rows(c)).toEqual(["market:4"]);
    expect(fx.calls).toHaveLength(1); // ONE read of the indexer's stream however many browsers
    expect(a.got.filter((m) => m.t === "bt")).toHaveLength(2); expect(off.got.filter((m) => m.t === "bt")).toHaveLength(0);
    // paused (a hidden tab): nothing more arrives, and turning it on again sends the marks and the beat again
    a.ws.send(JSON.stringify({ t: "feed", on: false, tr: ["alice"], mk: [] })); await sleep(40); const n = a.got.length;
    fx.write(sse("trade", { trader: "alice", slab_address: "MKT1", n: 5 }, "5.0")); await sleep(40); expect(a.got.length).toBe(n);
    a.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["alice"], mk: [] })); await sleep(40); expect(a.got.length).toBeGreaterThan(n);
    // the existing price protocol is untouched on the same socket
    s.hub.update("BTC", "x", 100); a.ws.send(JSON.stringify({ t: "sub", k: ["BTC"] })); await sleep(60); expect(a.got.find((m) => m.t === "px")?.d[0][1]).toBe(100);
  });
  it("no indexer url: feed frames are ignored and nothing is read", async () => {
    const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: { BTC: ["x"] }, startSources: () => () => {} }); servers.push(s);
    const a = await connect(s); a.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["x"], mk: [] })); await sleep(50);
    expect(s.relay).toBeNull(); expect(a.got.filter((m) => m.t !== "hello")).toEqual([]);
  });
});

class FakeWS {
  static all: FakeWS[] = []; static OPEN = 1; readyState = 0; sent: any[] = []; onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(public url: string) { FakeWS.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); } close() { this.readyState = 3; } open() { this.readyState = 1; this.onopen?.(); }
  push(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); } drop() { this.readyState = 3; this.onclose?.(); }
}
describe("LiveClient as a feed reader (one browser socket)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); FakeWS.all = []; });
  afterEach(() => vi.useRealTimers());
  it("a reader alone opens the socket, sends its filter, turns frames into feed events, and shares the socket with the prices", () => {
    let hidden = false; const c = new LiveClient({ url: () => "wss://live.test", WS: FakeWS as any, hidden: () => hidden, uiMs: () => 100, random: () => 0.5 });
    const ev: IndexerFeedEvent[] = [], st: boolean[] = [];
    c.setFeedFilter(["w", "seat"], ["m1"]);
    const stop = c.feed({ ev: (e) => ev.push(e), st: (o) => st.push(o) });
    expect(FakeWS.all).toHaveLength(1); const ws = FakeWS.all[0]; ws.open();
    expect(ws.sent.at(-1)).toEqual({ t: "feed", on: true, tr: ["seat", "w"], mk: ["m1"] }); expect(st).toEqual([false, true]);
    ws.push({ t: "bt", asOf: 1, slot: 2, passAgeMs: 3, ws: "up" }); ws.push({ t: "mk", d: [["M", "5", 1]] }); ws.push({ t: "tr", k: "trade", d: { n: 1 } }); ws.push({ t: "rs" }); ws.push({ t: "hello", now: 1, v: 1 });
    expect(ev).toEqual([{ kind: "beat", asOf: 1, slot: 2, passAgeMs: 3, ws: "up" }, { kind: "marks", asOf: 1_000_000, marks: [{ market: "M", markE6: "5", ageMs: 1 }] }, { kind: "trade", row: { n: 1 } }, { kind: "reset" }]);
    c.setFeedFilter(["w"], ["m1"]); expect(ws.sent.at(-1)).toEqual({ t: "feed", on: true, tr: ["w"], mk: ["m1"] }); const n = ws.sent.length; c.setFeedFilter(["w"], ["m1"]); expect(ws.sent.length).toBe(n); // an unchanged filter is not sent again
    c.subscribe("BTC", () => {}); expect(FakeWS.all).toHaveLength(1); expect(ws.sent.at(-1)).toEqual({ t: "sub", k: ["BTC"] }); // prices ride the same socket
    hidden = true; c.visibility(); expect(ws.sent.some((m) => m.t === "feed" && m.on === false)).toBe(true);
    ws.drop(); expect(st.at(-1)).toBe(false); stop();
  });
  it("the feed started again (a shown tab or a new socket) emits one reset, once the server answers; the first start emits none; frames after it was switched off are ignored", () => {
    let hidden = false; const c = new LiveClient({ url: () => "wss://live.test", WS: FakeWS as any, hidden: () => hidden, random: () => 0.5 });
    const ev: string[] = [], st: boolean[] = []; const beat = { t: "bt", asOf: 1, slot: 2, passAgeMs: 3, ws: "up", dex: "D" };
    const stop = c.feed({ ev: (e) => ev.push(e.kind), st: (o) => st.push(o) }); let ws = FakeWS.all[0]; ws.open(); ws.push(beat); expect(ev.splice(0)).toEqual(["beat"]);
    hidden = true; c.visibility(); ws.push(beat); expect(ev).toEqual([]); expect(st.at(-1)).toBe(false);
    hidden = false; c.visibility(); expect(st.at(-1)).toBe(true); expect(ev).toEqual([]); ws.push(beat); ws.push(beat); expect(ev.splice(0)).toEqual(["reset", "beat", "beat"]);
    ws.drop(); vi.advanceTimersByTime(2_000); ws = FakeWS.all[1]; ws.open(); ws.push({ t: "rs" }); ws.push(beat); expect(ev).toEqual(["reset", "beat"]); stop();
  });
});
