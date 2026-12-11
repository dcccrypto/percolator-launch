/**
 * RC6 #3: a 429'd RPC websocket must not reconnect-storm. web3.js builds its socket with
 * reconnect_interval = 1 s and max_reconnects = Infinity, so a handshake the public devnet RPC
 * refuses is retried every second for as long as the tab is open (15 handshakes in one e2e run),
 * each one a rate-limit hit that also starves the HTTP reads. Every failed attempt now doubles the
 * wait (with jitter, up to 5 min); the first good open resets it. Meanwhile there is no slot
 * heartbeat, so lib/accountPush.ts already falls back to its (backed-off) polling.
 */
export const WS_RECONNECT_BASE_MS = 1_000;
export const WS_RECONNECT_MAX_MS = 300_000;

interface WsClientLike {
  on(event: string, fn: (...a: unknown[]) => void): unknown;
  setReconnectInterval?: (ms: number) => void;
  reconnect_interval?: number;
}

/** Next wait after `failures` failed attempts in a row. */
export function wsReconnectDelay(failures: number, rand: () => number = Math.random): number {
  const base = Math.min(WS_RECONNECT_BASE_MS * 2 ** Math.max(0, failures), WS_RECONNECT_MAX_MS);
  return Math.round(base + rand() * 0.3 * base);
}

/** Attach the backoff to a web3.js Connection's websocket client. Safe when the internals are not there. */
export function guardWsReconnect(conn: unknown, rand: () => number = Math.random): void {
  const client = (conn as { _rpcWebSocket?: WsClientLike } | null)?._rpcWebSocket;
  if (!client || typeof client.on !== "function") return;
  let failures = 0;
  const set = (ms: number) => {
    if (typeof client.setReconnectInterval === "function") client.setReconnectInterval(ms);
    else client.reconnect_interval = ms;
  };
  client.on("error", () => {
    failures++;
    set(wsReconnectDelay(failures, rand));
  });
  client.on("open", () => {
    failures = 0;
    set(WS_RECONNECT_BASE_MS);
  });
}
