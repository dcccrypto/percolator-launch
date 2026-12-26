// @vitest-environment node
// aw2-app-crowd-1225-16: the pages count the feed again seconds after an indexer restart, not after 30 s.
import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket } from "ws";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { LiveClient } from "@/lib/live/client";
import { applyFeedEvent, isLive, setConnected, setPageDex, setTransport, _resetStore } from "@/lib/feed/store";

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("an indexer that refuses one question after it came back", () => {
  let liveSrv: LiveServer | null = null;
  let idxHttp: Server | null = null;

  afterEach(async () => {
    await liveSrv?.close();
    liveSrv = null;
    if (idxHttp) {
      await new Promise<void>((r) => idxHttp!.close(() => r()));
      idxHttp = null;
    }
    _resetStore();
  });

  it("17b-control: when indexer /lean/events is healthy at reconnect, relay attaches dex and browsers go live immediately", async () => {
    const DEX_ID = "Dex11111111111111111111111111111111111111111";
    const sseClients = new Set<import("node:http").ServerResponse>();
    idxHttp = createServer((req, res) => {
      if (req.url?.startsWith("/lean/events")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ events: [{ detail: { dex: DEX_ID } }] }));
        return;
      }
      if (req.url?.startsWith("/lean/stream")) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        sseClients.add(res);
        const t = setInterval(() => {
          if (!res.writableEnded) res.write(`event: beat\ndata: ${JSON.stringify({ asOf: Date.now(), slot: 501, passAgeMs: 100, ws: "up" })}\n\n`);
        }, 100);
        req.on("close", () => {
          clearInterval(t);
          sseClients.delete(res);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => idxHttp!.listen(0, "127.0.0.1", r));

    const { dexOf } = await import("@/lib/live/relay");
    const idx = `http://127.0.0.1:${(idxHttp!.address() as { port: number }).port}`;
    liveSrv = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { BTC: ["mock"] },
      indexerUrl: idx,
      indexerDex: () => dexOf(idx),
      startSources: () => () => {},
    });

    setPageDex(DEX_ID);
    setTransport("hub");
    const client = new LiveClient({
      url: () => `ws://127.0.0.1:${liveSrv!.port}`,
      WS: WebSocket as unknown as typeof globalThis.WebSocket,
      hidden: () => false,
    });
    const off = client.feed({ ev: applyFeedEvent, st: setConnected });
    await waitFor(() => isLive(), 2000);
    const liveOk = isLive();
    off();
    for (const r of sseClients) r.end();
    expect(liveOk).toBe(true);
  });

  it("17b-repro: after indexer outage, if dexOf() fails once at reconnect, relay omits dex for 30s so ALL 300 browsers reject every beat and stay non-live", async () => {
    const DEX_ID = "Dex11111111111111111111111111111111111111111";
    let eventsFails = true;
    const sseClients = new Set<import("node:http").ServerResponse>();

    idxHttp = createServer((req, res) => {
      if (req.url?.startsWith("/lean/events")) {
        if (eventsFails) {
          res.writeHead(503);
          res.end("warming up");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ events: [{ detail: { dex: DEX_ID } }] }));
        return;
      }
      if (req.url?.startsWith("/lean/stream")) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        sseClients.add(res);
        res.write(`event: beat\ndata: ${JSON.stringify({ asOf: Date.now(), slot: 500, passAgeMs: 100, ws: "up" })}\n\n`);
        const t = setInterval(() => {
          if (!res.writableEnded) res.write(`event: beat\ndata: ${JSON.stringify({ asOf: Date.now(), slot: 501, passAgeMs: 100, ws: "up" })}\n\n`);
        }, 150);
        req.on("close", () => {
          clearInterval(t);
          sseClients.delete(res);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => idxHttp!.listen(0, "127.0.0.1", r));

    const { dexOf } = await import("@/lib/live/relay");
    const idx = `http://127.0.0.1:${(idxHttp!.address() as { port: number }).port}`;
    liveSrv = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { BTC: ["mock"] },
      indexerUrl: idx,
      indexerDex: () => dexOf(idx),
      startSources: () => () => {},
    });

    setPageDex(DEX_ID);
    setTransport("hub");
    const client = new LiveClient({
      url: () => `ws://127.0.0.1:${liveSrv!.port}`,
      WS: WebSocket as unknown as typeof globalThis.WebSocket,
      hidden: () => false,
    });
    const off = client.feed({ ev: applyFeedEvent, st: setConnected });

    // Wait for initial SSE connection + failed dexOf + first beat
    await new Promise((r) => setTimeout(r, 300));
    // Indexer /lean/events recovers 300ms later!
    eventsFails = false;
    await waitFor(() => isLive(), 4_000); // the first retry comes after 1 s, the second 2 s later: far under the 30 s it was

    const liveAfterRecovery = isLive();
    off();
    for (const r of sseClients) r.end();

    // EXPECTED: quick retry (e.g. 2s exponential backoff) identifies dex so browsers go live promptly instead of waiting 30s
    // ACTUAL: relay.ts hardcodes 30_000ms flat retry for dexOf(), so all 300 browsers reject beats for 30 full seconds!
    expect(liveAfterRecovery).toBe(true);
  });
});
