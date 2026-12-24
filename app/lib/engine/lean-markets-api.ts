/**
 * /api/markets on a Lean build. The route's directory (Supabase registry + wrapper slab reads) describes the rust deployment and answers 503
 * on Lean; the Lean app lists markets from chain (components/lean/app), so this answer is only for other callers (scripts, link previews):
 * the public indexer's market rows, cached 30 s. Never a 5xx for "no data": an unreachable indexer is an empty list with `unavailable: true`.
 */

export async function leanMarketsResponse(fetcher: typeof fetch = fetch): Promise<{ status: number; body: unknown }> {
  const raw = (process.env.NEXT_PUBLIC_LEAN_INDEXER_URL ?? "").trim().replace(/\/+$/, "");
  const base = /^https?:\/\//.test(raw) ? raw : null;
  if (!base) return { status: 200, body: { engine: "lean", markets: [], unavailable: true } };
  try {
    const r = await fetcher(`${base}/lean/markets?limit=500`, { next: { revalidate: 30 } } as RequestInit);
    if (!r.ok) throw new Error(`indexer ${r.status}`);
    const j = (await r.json()) as { markets?: unknown };
    return { status: 200, body: { engine: "lean", markets: Array.isArray(j.markets) ? j.markets : [] } };
  } catch {
    return { status: 200, body: { engine: "lean", markets: [], unavailable: true } };
  }
}
