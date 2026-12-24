/** Server side of the shared page file (snapshot-build.ts): the two things its transport does so that a free RPC can answer a whole page. Reads only: a build sends nothing. */

/** waits before a read refused with HTTP 429 is asked again */
export const READ_RETRY_MS = [400, 1_200, 2_500];

/** A free RPC refuses reads for a moment: ask that read again, instead of losing it. No wait ends after `deadline` (ms, Date.now()). */
export function retryRefusedReads(inner: typeof fetch, deadline: number): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    for (let i = 0; ; i++) {
      const res = await inner(input, init), ms = READ_RETRY_MS[i];
      if (res.status !== 429 || ms === undefined || Date.now() + ms > deadline) return res;
      await new Promise<void>((r) => setTimeout(r, ms));
    }
  }) as typeof fetch;
}

type Req = { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };
type Waiting = { key: string; id: unknown; done: (r: Response) => void; fail: (e: unknown) => void; input: RequestInfo | URL; init?: RequestInit };
/** the most accounts one getMultipleAccounts may name */
const MAX_KEYS = 100;

/**
 * Reads of single accounts made at the same moment go out as one getMultipleAccounts, and each gets the answer its own getAccountInfo would have had
 * (`{ context, value }`). The Earn page asks for about 40 accounts one by one, and the public RPC allows 40 calls of one method per 10 s.
 */
export function mergeAccountReads(inner: typeof fetch): typeof fetch {
  const groups = new Map<string, Waiting[]>();
  const answer = (w: Waiting, body: object, status = 200) => w.done(new Response(JSON.stringify({ jsonrpc: "2.0", id: w.id, ...body }), { status, headers: { "content-type": "application/json" } }));
  const send = async (config: string, ws: Waiting[]) => {
    const [first] = ws, keys = [...new Set(ws.map((w) => w.key))];
    try {
      if (ws.length === 1) { first!.done(await inner(first!.input, first!.init)); return; }
      const res = await inner(first!.input, { ...first!.init, body: JSON.stringify({ jsonrpc: "2.0", id: "accounts", method: "getMultipleAccounts", params: [keys, JSON.parse(config)] }) });
      const json = (await res.json().catch(() => null)) as { result?: { context: unknown; value: unknown[] }; error?: unknown } | null;
      const r = json?.result;
      for (const w of ws) {
        if (res.ok && r && Array.isArray(r.value) && r.value.length === keys.length) answer(w, { result: { context: r.context, value: r.value[keys.indexOf(w.key)] } });
        else answer(w, { error: json?.error ?? { code: -32603, message: "no answer" } }, res.ok ? 200 : res.status);
      }
    } catch (e) { for (const w of ws) w.fail(e); }
  };
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    let q: Req | undefined;
    try { q = typeof init?.body === "string" ? (JSON.parse(init.body) as Req) : undefined; } catch { /* not ours */ }
    const p = q?.params as [unknown, unknown] | undefined;
    if (q?.method !== "getAccountInfo" || typeof p?.[0] !== "string") return inner(input, init);
    const key = p[0], config = JSON.stringify(p[1] ?? {}), id = q.id;
    return new Promise<Response>((done, fail) => {
      let ws = groups.get(config);
      if (!ws) { ws = []; groups.set(config, ws); setTimeout(() => { const all = groups.get(config)!; groups.delete(config); for (let i = 0; i < all.length; i += MAX_KEYS) void send(config, all.slice(i, i + MAX_KEYS)); }, 5); }
      ws.push({ key, id, done, fail, input, init });
    });
  }) as typeof fetch;
}
