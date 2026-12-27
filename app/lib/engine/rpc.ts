/** one try of a read; a node that takes the question and never answers is asked once more, then it is an error */
const READ_MS = 20_000;
/**
 * fetch for a Connection that rides out public-RPC rate limits: HTTP 429, 5xx and dropped sockets are retried with capped exponential
 * backoff (+ jitter); anything else is returned as is. The free devnet endpoint answers 429 under a normal journey
 * (reads + sends + the keeper's own traffic), and every flow here is idempotent at the RPC level (reads, or sends of an
 * already-signed transaction, which the cluster de-duplicates by signature).
 * `sendsOnce`: a sendTransaction is passed through, for a connection whose sends have their own re-send rule (lib/tx.ts sendSignedBytes).
 */
export function rateLimitRetryFetch(opts: { sendsOnce?: boolean; retries?: number; baseMs?: number; maxMs?: number; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; /** the longest one try of a read may take */ readMs?: number } = {}): typeof fetch {
  const retries = opts.retries ?? 8, base = opts.baseMs ?? 400, cap = opts.maxMs ?? 8000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const f = opts.fetchImpl ?? fetch;
    if (opts.sendsOnce && typeof init?.body === "string" && init.body.includes('"sendTransaction"')) return f(input, init);
    let res: Response | undefined, thrown: unknown;
    // A send whose earlier try got no clear answer (5xx, dropped socket) may be out. If a later try is turned away (429, 403, an unhealthy node, a program
    // that refuses it now), that first answer is the one to report: the later one reads as "nothing was sent".
    const isSend = typeof init?.body === "string" && init.body.includes('"sendTransaction"');
    let unclear: { res?: Response; thrown?: unknown } | null = null;
    // a node can take a question and never answer: a read is given up and asked once more, a send never (it may be out)
    const mayStop = !isSend && !init?.signal && typeof AbortSignal !== "undefined" && !!AbortSignal.timeout; let hung = 0;
    for (let i = 0; i <= retries; i++) {
      const signal = mayStop ? AbortSignal.timeout(opts.readMs ?? READ_MS) : undefined;
      try {
        res = await f(input, signal ? { ...init, signal } : init);
        thrown = undefined;
        if (res.status !== 429 && res.status < 500) { if (unclear && await turnedAway(res)) break; return res; }
        if (isSend && res.status !== 429) unclear ??= { res };
      } catch (e) {
        thrown = e; // a dropped socket ("fetch failed") is as transient as a 429 on a public endpoint
        if (isSend) unclear ??= { thrown: e };
        if (signal?.aborted && ++hung === 2) break;
      }
      if (i < retries) await sleep(Math.min(cap, base * 2 ** i) * (0.75 + Math.random() * 0.5));
    }
    if (unclear && thrown === undefined) { if (unclear.res) return unclear.res; throw unclear.thrown; }
    if (thrown !== undefined) throw thrown;
    return res!;
  }) as typeof fetch;
}

/** After an unclear try only two answers say what became of the transaction: it was taken in, or it "has already been processed". Any refusal may be about a transaction that landed a moment ago. */
async function turnedAway(res: Response): Promise<boolean> {
  if (!res.ok) return true;
  const text = await res.clone().text().catch(() => "");
  return /"error"\s*:/.test(text) && !/already been processed/i.test(text);
}
