/** Server-side reader for the runtime incident JSON (app/api/incident/route.ts has the contract). */
import { parseRuntimeIncident, type RuntimeIncident } from "@/lib/maintenance";

const FETCH_TIMEOUT_MS = 3_000;
const MEMO_MS = 15_000;
const MAX_BODY_BYTES = 4_096;

let memo: { at: number; url: string; value: RuntimeIncident } | null = null;

export function incidentSourceUrl(env: Record<string, string | undefined>): string | null {
  const raw = env.INCIDENT_CONFIG_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export async function readIncident(url: string | null, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<RuntimeIncident> {
  const off = parseRuntimeIncident(null);
  if (!url) return off;
  if (memo && memo.url === url && now - memo.at < MEMO_MS) return memo.value;
  let value = off;
  try {
    const res = await fetchImpl(url, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.ok) {
      const text = await res.text();
      if (text.length <= MAX_BODY_BYTES) value = parseRuntimeIncident(JSON.parse(text));
    }
  } catch {
    value = off;
  }
  memo = { at: now, url, value };
  return value;
}

/** Test hook: forget the memoised read. */
export function resetIncidentMemo(): void {
  memo = null;
}
