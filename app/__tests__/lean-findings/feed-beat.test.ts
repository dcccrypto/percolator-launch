// @vitest-environment node
/** The hub passes on the last beat of the indexer as old as it is. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as WS } from "ws";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { FEED_HEARD_MS } from "@/lib/feed/limits";
import { BEAT_HEARD_MS } from "@/lib/live/relay";
import { _resetStore, applyFeedEvent, isLive, setConnected, setPageDex, setTransport } from "@/lib/feed/store";

let servers: LiveServer[] = [];
const closers: (() => void)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  _resetStore();
  for (const s of servers) await s.close();
  servers = [];
  closers.splice(0).forEach((c) => c());
});

describe("live server replays stale cached relay.beat without aging or freshness check", () => {
  it("a client connecting 15s after the last indexer beat (> 12s FEED_HEARD_MS) must NOT receive a fresh-looking beat that makes the store treat the stalled indexer as live", async () => {
    const dex = "Dex1111111111111111111111111111111111111111";
    let pushChunk!: (s: string) => void;
    const sseStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const enc = new TextEncoder();
        pushChunk = (s: string) => ctrl.enqueue(enc.encode(s));
      },
    });
    const relayFetch: typeof fetch = async () =>
      new Response(sseStream, { status: 200, headers: { "content-type": "text/event-stream" } });

    const s = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { BTC: ["x"] },
      startSources: () => () => {},
      indexerUrl: "http://indexer.local",
      relayFetch,
      indexerDex: async () => dex,
    });
    servers.push(s);

    // Indexer sends one healthy beat at t = 0, then stalls silently for 15s (< 20s IDLE_MS, > 12s FEED_HEARD_MS).
    const t0 = Date.now();
    pushChunk(`event: beat\ndata: ${JSON.stringify({ asOf: t0, slot: 100, passAgeMs: 100, ws: "up", dex })}\n\n`);
    await new Promise((r) => setTimeout(r, 80));

    // Simulate 15 seconds passing with no further beats from the indexer by shifting Date.now()
    // (real timers keep socket I/O running cleanly; only Date.now advances 15s, well under 20s IDLE_MS).
    const realNow = Date.now;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 15_000);
    try {
      const ws = new WS(`ws://127.0.0.1:${s.port}`);
      closers.push(() => ws.terminate());
      const got: Record<string, unknown>[] = [];
      await new Promise<void>((res) => {
        ws.on("message", (d) => got.push(JSON.parse(d.toString())));
        ws.on("open", () => res());
      });
      ws.send(JSON.stringify({ t: "feed", on: true }));
      await new Promise((r) => setTimeout(r, 100));

      const beatMsg = got.find((m) => m.t === "bt");
      _resetStore();
      setPageDex(dex);
      setTransport("hub");
      setConnected(true);
      if (beatMsg) {
        applyFeedEvent({
          kind: "beat",
          asOf: Number(beatMsg.asOf),
          slot: beatMsg.slot as number | null,
          passAgeMs: beatMsg.passAgeMs as number | null,
          ws: beatMsg.ws as "up" | "down" | "off" | null,
          dex: beatMsg.dex as string | undefined,
        });
      }
      // 15s have elapsed since the indexer last spoke (> 12s FEED_HEARD_MS):
      // the new browser must NOT believe the feed is live!
      expect(15_000).toBeGreaterThan(FEED_HEARD_MS); expect(BEAT_HEARD_MS).toBe(FEED_HEARD_MS);
      expect(isLive()).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
