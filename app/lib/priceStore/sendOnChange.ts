/**
 * Send-on-change for the price feed: broadcast a slab's price only when it differs from the last one sent, or as a
 * keep-alive after `keepAliveMs` so clients (priceStore LIVE_TICK_STALE_MS = 10 s) never mistake a quiet market for a
 * dead feed. Pure, so it is unit-tested; the server owns the clock.
 */
export function createSendOnChange(keepAliveMs = 5000, now: () => number = Date.now) {
  const last = new Map<string, { e6: bigint; at: number }>();
  let sent = 0;
  let suppressed = 0;
  return {
    shouldSend(slab: string, e6: bigint): boolean {
      const p = last.get(slab);
      const t = now();
      if (p && p.e6 === e6 && t - p.at < keepAliveMs) {
        suppressed++;
        return false;
      }
      last.set(slab, { e6, at: t });
      sent++;
      return true;
    },
    forget(slab: string) {
      last.delete(slab);
    },
    stats: () => ({ sent, suppressed }),
  };
}
