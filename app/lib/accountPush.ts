/**
 * Push first, poll only as a fallback (perf-1208, plan docs/perf/e2e-latency-plan-1208.md).
 *
 * Account updates arrive over the RPC WebSocket (`accountSubscribe`). A ref-counted `slotSubscribe`
 * heartbeat per Connection proves the socket is alive even when the account is quiet, so the old fixed
 * 3/4/10/60 s polls only run while the socket is NOT healthy. While it is healthy a slow safety read
 * (PUSH_SAFETY_POLL_MS) still runs, so a silently lost subscription costs at most that long.
 */
import type { AccountInfo, Commitment, Connection, PublicKey } from "@solana/web3.js";

/** Safety read cadence while the WebSocket is healthy. */
export const PUSH_SAFETY_POLL_MS = 30_000;
/** The socket counts as healthy when a slot notification arrived within this window. */
export const WS_HEALTHY_WITHIN_MS = 3_000;

interface Heartbeat {
  last: number;
  refs: number;
  subId: number | null;
}
const beats = new WeakMap<Connection, Heartbeat>();

/** Keep one slot heartbeat per connection alive while anything uses it. Returns the release function. */
export function retainWsHeartbeat(conn: Connection, now: () => number = Date.now): () => void {
  let hb = beats.get(conn);
  if (!hb) {
    hb = { last: 0, refs: 0, subId: null };
    beats.set(conn, hb);
  }
  const h = hb;
  h.refs++;
  if (h.subId === null) {
    try {
      h.subId = conn.onSlotChange(() => {
        h.last = now();
      });
    } catch {
      h.subId = null; // no WS: wsHealthy stays false, callers keep polling
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    h.refs--;
    if (h.refs <= 0 && h.subId !== null) {
      const id = h.subId;
      h.subId = null;
      h.last = 0;
      void Promise.resolve(conn.removeSlotChangeListener(id)).catch(() => {});
    }
  };
}

/** True while the connection's slot heartbeat is recent. */
export function wsHealthy(conn: Connection, now: number = Date.now()): boolean {
  const h = beats.get(conn);
  return !!h && h.subId !== null && h.last > 0 && now - h.last <= WS_HEALTHY_WITHIN_MS;
}

export interface PushThenPollOptions {
  connection: Connection;
  keys: readonly PublicKey[];
  /** One pushed account update (index into `keys`). */
  onPush: (index: number, info: AccountInfo<Buffer>) => void;
  /** Full read (initial load, fallback poll and safety read). */
  read: () => void | Promise<void>;
  /** Poll cadence while the WebSocket is NOT healthy (the old fixed cadence). */
  fallbackMs: number;
  /** Read cadence while it is healthy (default PUSH_SAFETY_POLL_MS). */
  safetyMs?: number;
  commitment?: Commitment;
  /** Run `read` immediately (default true). */
  initialRead?: boolean;
  now?: () => number;
}

/** Subscribe `keys`, read once, then poll only at the fallback cadence while the socket is unhealthy. Returns stop. */
export function pushThenPoll(o: PushThenPollOptions): () => void {
  const now = o.now ?? Date.now;
  const safety = o.safetyMs ?? PUSH_SAFETY_POLL_MS;
  let stopped = false;
  const release = retainWsHeartbeat(o.connection, now);
  const subs: number[] = [];
  o.keys.forEach((key, i) => {
    try {
      subs.push(
        o.connection.onAccountChange(
          key,
          (info) => {
            if (!stopped) o.onPush(i, info);
          },
          o.commitment ? { commitment: o.commitment } : undefined,
        ),
      );
    } catch {
      /* no WS: the fallback poll covers it */
    }
  });

  const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRead = 0;
  const run = async () => {
    lastRead = now();
    try {
      await o.read();
    } catch {
      /* the caller's read owns its error state */
    }
  };
  // Re-check every min(fallbackMs, safety) (finding 6: checking every fallbackMs made a 30 s safety read run
  // every 60 s when fallbackMs was 60 s); only read when the socket is unhealthy or the safety window passed.
  const checkMs = Math.max(250, Math.min(o.fallbackMs, safety));
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      if (stopped) return;
      if (visible()) {
        const due = wsHealthy(o.connection, now()) ? safety : o.fallbackMs;
        if (now() - lastRead >= due) await run();
      }
      schedule();
    }, checkMs);
  };
  const onVis = () => {
    if (!stopped && visible()) void run();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
  if (o.initialRead !== false) void run();
  else lastRead = now();
  schedule();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
    for (const id of subs) void Promise.resolve(o.connection.removeAccountChangeListener(id)).catch(() => {});
    release();
  };
}
