/**
 * The shared store behind the limits (our own, spoken to as Upstash is: UPSTASH_REDIS_REST_URL / _TOKEN).
 * It is in one place, so a call gets a short deadline and one more try, and after a failure it is left alone for a few seconds:
 * pages keep reading, and nothing waits on it request after request.
 */
import { Redis } from "@upstash/redis";

/** no single call outlives this */
export const STORE_TIMEOUT_MS = 1_500;
/** how long a store that failed is not asked again (per server instance) */
export const STORE_AWAY_MS = 5_000;

export function limitStore(url: string, token: string): Redis {
  return new Redis({ url, token, retry: { retries: 1, backoff: () => 50 }, signal: () => AbortSignal.timeout(STORE_TIMEOUT_MS) });
}

let awayUntil = 0;

/**
 * Ask the store through this. It throws when the store is away, also where @upstash/ratelimit would not: after its own
 * time limit that library answers `success: true`, which would open every limit just when the store hangs.
 */
export async function askStore<T extends { reason?: string }>(call: () => Promise<T>): Promise<T> {
  if (Date.now() < awayUntil) throw new Error("the limit store was away a moment ago");
  try {
    const answer = await call();
    if (answer.reason === "timeout") throw new Error("the limit store did not answer in time");
    return answer;
  } catch (err) {
    awayUntil = Date.now() + STORE_AWAY_MS;
    throw err;
  }
}

/** tests only */
export function forgetStoreAway(): void {
  awayUntil = 0;
}
