/**
 * fetch for a Connection that rides out public-RPC rate limits: HTTP 429, 5xx and dropped sockets are retried with capped exponential
 * backoff (+ jitter); anything else is returned as is. The free devnet endpoint answers 429 under a normal journey
 * (reads + sends + the keeper's own traffic), and every flow here is idempotent at the RPC level (reads, or sends of an
 * already-signed transaction, which the cluster de-duplicates by signature).
 * `sendsOnce`: a sendTransaction is passed through, for a connection whose sends have their own re-send rule (lib/tx.ts sendSignedBytes).
 */
export function rateLimitRetryFetch(opts: { sendsOnce?: boolean; retries?: number; baseMs?: number; maxMs?: number; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): typeof fetch {
  const retries = opts.retries ?? 8, base = opts.baseMs ?? 400, cap = opts.maxMs ?? 8000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const f = opts.fetchImpl ?? fetch;
    if (opts.sendsOnce && typeof init?.body === "string" && init.body.includes('"sendTransaction"')) return f(input, init);
    let res: Response | undefined, thrown: unknown;
    for (let i = 0; i <= retries; i++) {
      try {
        res = await f(input, init);
        thrown = undefined;
        if (res.status !== 429 && res.status < 500) return res;
      } catch (e) {
        thrown = e; // a dropped socket ("fetch failed") is as transient as a 429 on a public endpoint
      }
      if (i < retries) await sleep(Math.min(cap, base * 2 ** i) * (0.75 + Math.random() * 0.5));
    }
    if (thrown !== undefined) throw thrown;
    return res!;
  }) as typeof fetch;
}
