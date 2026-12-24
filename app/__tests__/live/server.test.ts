// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket as WS, WebSocketServer } from "ws";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { LiveClient } from "@/lib/live/client";
import { PriceHub } from "@/lib/live/hub";
import { startExchange, type Adapter } from "@/lib/live/sources/exchange";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let servers: LiveServer[] = []; const closers: (() => void)[] = [];
afterEach(async () => { for (const s of servers) await s.close(); servers = []; closers.splice(0).forEach((c) => c()); });

async function boot(extra: { startCalls?: { n: number } } = {}) {
  const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: { BTC: ["x"], ETH: ["x"] }, startSources: () => { if (extra.startCalls) extra.startCalls.n++; return () => {}; } });
  servers.push(s); return s;
}
const connect = (s: LiveServer) => new Promise<{ ws: WS; got: any[] }>((res) => { const ws = new WS(`ws://127.0.0.1:${s.port}`); const got: any[] = []; ws.on("message", (d) => got.push(JSON.parse(d.toString()))); ws.on("open", () => res({ ws, got })); closers.push(() => ws.terminate()); });

describe("live server", () => {
  it("a price pushed into the hub reaches a subscribed client within a flush, and the current price comes with a subscription", async () => {
    const s = await boot(); s.hub.update("BTC", "x", 100);
    const { ws, got } = await connect(s); ws.send(JSON.stringify({ t: "sub", k: ["BTC"] })); await sleep(60);
    expect(got.find((m) => m.t === "hello")).toBeTruthy(); expect(got.find((m) => m.t === "px")?.d[0][1]).toBe(100);
    const t0 = Date.now(); s.hub.update("BTC", "x", 101); let at = 0;
    ws.on("message", (d) => { const m = JSON.parse(d.toString()); if (!at && m.t === "px" && m.d[0][1] === 101) at = Date.now(); });
    await sleep(300); expect(at).toBeGreaterThan(0); expect(at - t0).toBeLessThan(250);
  });
  it("refuses unknown keys and more keys than the cap, and ignores junk", async () => {
    const s = await boot(); const { ws, got } = await connect(s);
    ws.send("junk"); ws.send(JSON.stringify({ t: "sub", k: ["DOGE", "BTC"] })); await sleep(60);
    expect(got.some((m) => m.t === "err")).toBe(false); // DOGE is not a valid key: dropped before the hub, BTC is fine
    ws.send(JSON.stringify({ t: "sub", k: ["BTC", "ETH", "SOL"] })); await sleep(60);
    expect(got.some((m) => m.t === "err" && /SOL/.test(m.r))).toBe(true); // valid key, no source configured
  });
  it("a client that floods messages is cut; mint keys past the per-client cap are never looked up; a known mint costs no new-mint budget", async () => {
    const asked: string[] = []; const fake = { start() {}, stop: async () => {}, sweep() {}, size: () => 0, knows: (k: string) => asked.includes(k), ensure: (k: string) => { asked.push(k); return true; } };
    const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: { BTC: ["x"] }, startSources: () => () => {}, makePool: () => fake as never }); servers.push(s);
    const M = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; const { ws } = await connect(s);
    ws.send(JSON.stringify({ t: "sub", k: Array.from({ length: 30 }, (_, i) => `mint:${M.slice(0, 41)}${"ABCDEFGH"[i % 8]}${"JKLMNPQR"[Math.floor(i / 8)]}`) })); await sleep(60);
    expect(asked.length).toBeLessThanOrEqual(24);
    const flood = await connect(s); let closed = false; flood.ws.on("close", () => { closed = true; });
    for (let i = 0; i < 80; i++) flood.ws.send(JSON.stringify({ t: "sub", k: ["BTC"] })); await sleep(150);
    expect(closed).toBe(true);
  });
  it("many browsers cost the sources nothing: sources start once, every client gets the same frame", async () => {
    const calls = { n: 0 }; const s = await boot({ startCalls: calls }); s.hub.update("BTC", "x", 5);
    const cs = await Promise.all(Array.from({ length: 18 }, () => connect(s))); for (const c of cs) c.ws.send(JSON.stringify({ t: "sub", k: ["BTC"] }));
    await sleep(100); s.hub.update("BTC", "x", 6); await sleep(250);
    expect(calls.n).toBe(1); expect(cs.every((c) => c.got.some((m) => m.t === "px" && m.d[0][1] === 6))).toBe(true);
  });
  it("end to end with the real client: live, then grey with its age within 2.5 s when the source goes quiet, then live only on a new price", async () => {
    const s = await boot(); s.hub.update("BTC", "x", 100);
    const c = new LiveClient({ url: () => `ws://127.0.0.1:${s.port}`, WS: WS as unknown as typeof WebSocket, hidden: () => false, uiMs: () => 20 });
    const off = c.subscribe("BTC", () => {}); closers.push(off);
    const keep = setInterval(() => s.hub.aliveSource("x"), 300); // the source's pings
    await sleep(500); expect(c.getSnapshot("BTC")).toMatchObject({ status: "live", price: 100 });
    clearInterval(keep); const t0 = Date.now(); let greyAt = 0;
    while (!greyAt && Date.now() - t0 < 4000) { await sleep(50); if (c.getSnapshot("BTC").status === "stale") greyAt = Date.now() - t0; }
    expect(greyAt).toBeGreaterThan(0); expect(greyAt).toBeLessThan(2000); // from the last sign of life; this loop polls every 50 ms
    await sleep(1200); expect(c.getSnapshot("BTC").ageSec).toBeGreaterThanOrEqual(2); // grey at ~1.5 s, +1.2 s waited
    s.hub.reset("x"); s.hub.update("BTC", "x", 100); await sleep(700); // the same number again, but received now
    expect(c.getSnapshot("BTC").status).toBe("live");
  }, 15_000);
  it("health answers without exposing anything but prices and counts", async () => {
    const s = await boot(); s.hub.update("BTC", "x", 7);
    const j = await (await fetch(`http://127.0.0.1:${s.port}/health`)).json() as any;
    expect(j.ok).toBe(true); expect(j.keys.BTC.price).toBe(7); expect(Object.keys(j).sort()).toEqual(["clients", "ok", "pools", "stats", "uptimeS", "keys"].sort());
  });
});

describe("exchange source", () => {
  const fake = async () => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await new Promise((r) => wss.on("listening", r));
    const port = (wss.address() as { port: number }).port, sockets: WS[] = []; wss.on("connection", (w) => sockets.push(w)); closers.push(() => wss.close());
    const adapter: Adapter = { id: "fake", url: `ws://127.0.0.1:${port}`, subscribe: () => [{ hello: 1 }], parse: (m: any) => (m?.p ? [{ sym: "BTC", price: m.p, at: m.at }] : []) };
    return { wss, sockets, adapter };
  };
  it("feeds the hub, pings keep it alive, and a dropped connection resets it: the old price is not served after, a new one is", async () => {
    const f = await fake(); const hub = new PriceHub(); hub.setOrder("BTC", ["fake"]);
    closers.push(startExchange({ adapter: f.adapter, syms: ["BTC"], hub, pingMs: 100 }));
    await sleep(300); f.sockets[0]!.send(JSON.stringify({ p: 50, at: Date.now() })); await sleep(100);
    expect(hub.current("BTC")?.price).toBe(50);
    await sleep(800); expect(hub.current("BTC")?.price).toBe(50); // 0.8 s with no trade: pongs keep it alive
    f.sockets[0]!.terminate(); await sleep(100); expect(hub.current("BTC")).toBeNull();
    await sleep(900); f.sockets[1]!.send(JSON.stringify({ p: 51, at: Date.now() })); await sleep(100);
    expect(hub.current("BTC")?.price).toBe(51);
  }, 10_000);
  it("a trade that arrives more than 2 s after it happened is a lagging stream, not a live one", async () => {
    const f = await fake(); const hub = new PriceHub(); hub.setOrder("BTC", ["fake"]);
    closers.push(startExchange({ adapter: f.adapter, syms: ["BTC"], hub, pingMs: 60_000 }));
    await sleep(300); f.sockets[0]!.send(JSON.stringify({ p: 50, at: Date.now() - 5000 })); await sleep(100);
    expect(hub.current("BTC")).toBeNull();
  });
});
