// @vitest-environment node
/** Review of #4139, hub side: each test states the claimed behaviour; a red test is a finding. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket as WS } from "ws";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { LiveClient } from "@/lib/live/client";
import { _resetStore, applyFeedEvent, getFeed, isLive, onFeedReset, onFeedRow, setConnected } from "@/lib/feed/store";
import { overlayMarks } from "@/lib/feed/overlay";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (event: string, data: unknown, id?: string) => `event: ${event}\n${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`;
/** an indexer that can be stopped: while `up` is false every connection is refused */
function indexer() {
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null; const o = { up: true }; const enc = new TextEncoder();
  const f = (async (_u: string, init: RequestInit) => {
    if (!o.up) throw new Error("refused");
    return { ok: true, status: 200, body: new ReadableStream<Uint8Array>({ start(c) { ctl = c; init.signal?.addEventListener("abort", () => { try { c.error(new Error("aborted")); } catch { /* closed */ } }); } }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { f, write: (s: string) => ctl!.enqueue(enc.encode(s)), stop: () => { o.up = false; ctl!.close(); } };
}
let servers: LiveServer[] = [], socks: WS[] = [], stops: (() => void)[] = [];
const boot = async (f: typeof fetch) => { const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: { BTC: ["x"] }, startSources: () => () => {}, indexerUrl: "http://idx", relayFetch: f }); servers.push(s); await sleep(30); return s; };
const open = (s: LiveServer, xff?: string) => new Promise<{ ws: WS; got: any[] }>((res) => { const ws = new WS(`ws://127.0.0.1:${s.port}`, xff ? { headers: { "x-forwarded-for": xff } } : {}); socks.push(ws); const got: any[] = []; ws.on("message", (d) => got.push(JSON.parse(d.toString()))); ws.on("error", () => {}); ws.on("open", () => res({ ws, got })); });
beforeEach(() => _resetStore());
afterEach(async () => { stops.splice(0).forEach((x) => x()); for (const w of socks.splice(0)) w.terminate(); for (const s of servers.splice(0)) await s.close(); });

describe("hub", () => {
  it("R3: hub up, indexer down: a page that opens now is not live and shows no mark from before the outage", async () => {
    const ix = indexer(), s = await boot(ix.f);
    ix.write(sse("beat", { asOf: 1, slot: 7, passAgeMs: 5, ws: "up" }) + sse("marks", { asOf: 1, m: [["MKT", "100", 0]] })); await sleep(30);
    ix.stop(); await sleep(150); expect(s.relay!.connected).toBe(false);
    const readAt = Date.now(); // the page reads the chain now: 200
    const c = new LiveClient({ url: () => `ws://127.0.0.1:${s.port}`, WS: WS as any, hidden: () => false }); stops.push(c.feed({ ev: applyFeedEvent, st: setConnected }));
    await sleep(150);
    const shown = overlayMarks([{ address: { toBase58: () => "MKT" }, markPrice: 200n }], getFeed().marks, readAt, isLive());
    expect({ live: isLive(), mark: shown[0].markPrice }).toEqual({ live: false, mark: 200n });
  });
  it("R5: a browser whose socket dropped while its own trade was pushed gets the row or a reset after it is back", async () => {
    const ix = indexer(), s = await boot(ix.f); let sock: WS | null = null; let heard = 0;
    class Tap extends WS { constructor(u: string) { super(u); sock = this as unknown as WS; } }
    onFeedRow(() => { heard++; }); onFeedReset(() => { heard++; });
    const c = new LiveClient({ url: () => `ws://127.0.0.1:${s.port}`, WS: Tap as any, hidden: () => false, random: () => 0 }); c.setFeedFilter(["me"], []); stops.push(c.feed({ ev: applyFeedEvent, st: setConnected }));
    await sleep(80); ix.write(sse("beat", { asOf: 1, slot: 7, passAgeMs: 5, ws: "up" })); await sleep(30); expect(isLive()).toBe(true);
    sock!.terminate(); await sleep(50); ix.write(sse("trade", { trader: "me", slab_address: "MKT" }, "5.0")); await sleep(900);
    expect(isLive()).toBe(true); // back, and again allowed to slow every poll to 300 s
    expect(heard).toBeGreaterThan(0);
  });
  it("R7: one browser's flood does not cut another browser behind the same proxy", async () => {
    const ix = indexer(), s = await boot(ix.f), a = await open(s, "1.1.1.1"), b = await open(s, "2.2.2.2"); let cut = false; b.ws.on("close", () => { cut = true; });
    for (let i = 0; i < 60; i++) a.ws.send(JSON.stringify({ t: "sub", k: [] })); await sleep(60);
    b.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["b"], mk: [] })); await sleep(100);
    expect(cut).toBe(false);
  });
  it("R8: a client that turns the feed on with many markets is not cut by its own snapshot", async () => {
    const ix = indexer(), s = await boot(ix.f), N = 20_000; let cut = false;
    for (let i = 0; i < N; i++) { const k = `MKT${i}`.padEnd(44, "x"); s.relay!.marks.set(k, [k, "123456789", 1]); }
    const a = await open(s); a.ws.on("close", () => { cut = true; }); a.ws.send(JSON.stringify({ t: "feed", on: true, tr: [], mk: [] })); await sleep(400);
    expect({ cut, rows: a.got.filter((m) => m.t === "mk").reduce((n, m) => n + m.d.length, 0) }).toEqual({ cut: false, rows: N });
  });
  it.each([200, 1_000, 3_000])("R8 size probe: %i markets fit", async (N) => {
    const ix = indexer(), s = await boot(ix.f); let cut = false;
    for (let i = 0; i < N; i++) { const k = `MKT${i}`.padEnd(44, "x"); s.relay!.marks.set(k, [k, "123456789", 1]); }
    const a = await open(s); a.ws.on("close", () => { cut = true; }); a.ws.send(JSON.stringify({ t: "feed", on: true, tr: [], mk: [] })); await sleep(300);
    expect(cut).toBe(false);
  });
  it("control: another trader's row is not relayed, malformed frames do not hurt the socket", async () => {
    const ix = indexer(), s = await boot(ix.f), a = await open(s);
    for (const x of ["{", '{"t":"feed","on":1}', '{"t":"feed","on":true,"tr":{"a":1},"mk":[null,{}]}']) a.ws.send(x);
    a.ws.send(JSON.stringify({ t: "feed", on: true, tr: ["me"], mk: ["M"] })); await sleep(40);
    ix.write(sse("trade", { trader: "you", slab_address: "Z" }, "1.0") + sse("trade", { trader: "me", slab_address: "Z" }, "2.0") + sse("trade", { trader: "you", slab_address: "M" }, "3.0")); await sleep(50);
    expect(a.got.filter((m) => m.t === "tr").map((m) => `${m.d.trader}${m.d.slab_address}`)).toEqual(["meZ", "youM"]);
  });
});
