/**
 * RC6 #3: a websocket the RPC refuses (429) backs off exponentially instead of reconnecting every
 * second, and a good open resets it. Uses a real web3.js Connection and its real socket client.
 */
import { describe, expect, it, vi } from "vitest";
import { Connection } from "@solana/web3.js";
import { WS_RECONNECT_BASE_MS, WS_RECONNECT_MAX_MS, guardWsReconnect, wsReconnectDelay } from "@/lib/ws-backoff";

type Client = { reconnect_interval: number; emit: (e: string, ...a: unknown[]) => void };
const clientOf = (c: Connection) => (c as unknown as { _rpcWebSocket: Client })._rpcWebSocket;

describe("ws reconnect backoff", () => {
  it("web3.js default is a 1 s reconnect with no growth (the storm)", () => {
    const c = new Connection("http://localhost:1", { wsEndpoint: "ws://localhost:1" });
    expect(clientOf(c).reconnect_interval).toBe(1000);
    clientOf(c).emit("error", new Error("429"));
    expect(clientOf(c).reconnect_interval).toBe(1000);
  });

  it("each failed handshake doubles the wait, capped, and a good open resets it", () => {
    const c = new Connection("http://localhost:1", { wsEndpoint: "ws://localhost:1" });
    guardWsReconnect(c, () => 0);
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      clientOf(c).emit("error", new Error("Unexpected server response: 429"));
      seen.push(clientOf(c).reconnect_interval);
    }
    expect(seen.slice(0, 4)).toEqual([2000, 4000, 8000, 16000]);
    expect(Math.max(...seen)).toBe(WS_RECONNECT_MAX_MS);
    clientOf(c).emit("open");
    expect(clientOf(c).reconnect_interval).toBe(WS_RECONNECT_BASE_MS);
  });

  it("jitter stays within +30%", () => {
    expect(wsReconnectDelay(3, () => 1)).toBe(Math.round(8000 * 1.3));
  });

  it("does nothing on an object without a socket client", () => {
    expect(() => guardWsReconnect({})).not.toThrow();
    expect(() => guardWsReconnect(null)).not.toThrow();
  });
});

describe("the app's shared Connection is guarded", () => {
  it("a refused handshake on useConnectionCompat()'s connection lengthens the wait", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useConnectionCompat } = await import("@/hooks/useWalletCompat");
    const { result } = renderHook(() => useConnectionCompat());
    const c = clientOf(result.current.connection);
    c.emit("error", new Error("429"));
    expect(c.reconnect_interval).toBeGreaterThanOrEqual(2000);
  });
});
