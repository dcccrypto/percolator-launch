/**
 * UX WP-10 (audit §4.9, RP-1): one tiny client-side store of "can we reach Solana?". The batching
 * RPC fetch (lib/batchRpc.ts) reports every outcome here. Degraded after 2 consecutive failed
 * calls, or at once on -32005 (rate limited) / -32603 (internal error); the next success clears
 * it. The ConnectionBar renders "Reconnecting to Solana…" while degraded.
 */
export const RPC_FAIL_STREAK = 2;
const IMMEDIATE_CODES = new Set([-32005, -32603]);

let streak = 0;
let degraded = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (next === degraded) return;
  degraded = next;
  for (const l of listeners) l();
}

/** Report one RPC outcome: ok, or a failure (optionally with its JSON-RPC error code / HTTP 429). */
export function reportRpcOutcome(ok: boolean, code?: number | null): void {
  if (ok) {
    streak = 0;
    set(false);
    return;
  }
  streak++;
  if ((code !== undefined && code !== null && IMMEDIATE_CODES.has(code)) || streak >= RPC_FAIL_STREAK) set(true);
}

/** JSON-RPC error code in a response body, if any (a batch: the first error). */
export function rpcErrorCode(bodyJson: string): number | null {
  try {
    const v = JSON.parse(bodyJson) as unknown;
    const arr = Array.isArray(v) ? v : [v];
    for (const x of arr) {
      const c = (x as { error?: { code?: unknown } } | null)?.error?.code;
      if (typeof c === "number") return c;
    }
  } catch {
    /* not JSON */
  }
  return null;
}

const retryListeners = new Set<() => void>();

/** Something that should try again at once when the user presses Retry (the batch transport, a balance read). */
export function onRpcRetry(fn: () => void): () => void {
  retryListeners.add(fn);
  return () => retryListeners.delete(fn);
}

/** The user pressed Retry (RC6): every registered listener runs; one broken one does not stop the rest. */
export function requestRpcRetry(): void {
  for (const fn of [...retryListeners]) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Retry (RC8.1, outside batchRpc): one real read through our own /api/rpc route. A good answer clears the
 * degraded bar at once; a bad one leaves it (the next batch outcome decides). Never throws.
 */
export async function probeRpcNow(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
    });
    const text = await res.text();
    const ok = res.ok && rpcErrorCode(text) === null;
    if (ok) reportRpcOutcome(true);
    return ok;
  } catch {
    return false;
  }
}

export const rpcHealth = {
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  getSnapshot: (): boolean => degraded,
  getServerSnapshot: (): boolean => false,
};

/** For tests only. */
export function __resetRpcHealthForTest(): void {
  streak = 0;
  degraded = false;
}
