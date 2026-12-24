/**
 * Programs the /api/rpc proxy may run getProgramAccounts against on a LEAN build, besides the Rust build's own list (GH#2204 pins the
 * program so a dataSize filter alone cannot dump a busy program). The Lean app scans Core's markets/portfolios and the companions'
 * records (launcher, FeedRelay, RC cfgs), none of which are in the Rust list: the proxy answered "restricted to Percolator programs"
 * and /lean showed no markets.
 *
 * Server side only. Sources (a public key list, never a secret):
 *   LEAN_STACK_MANIFEST  path of a stack manifest (percolator-lean-stack/1): every `programs.<name>.id`
 *   LEAN_PROGRAM_IDS     comma-separated program ids
 * Empty unless NEXT_PUBLIC_PERCOLATOR_ENGINE=lean. A missing / unreadable manifest yields nothing for that source (the proxy stays closed).
 */
import fs from "node:fs";

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const cache = new Map<string, { mtimeMs: number; ids: string[] }>();

function fromManifest(file: string): string[] {
  try {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.ids;
    const m = JSON.parse(fs.readFileSync(file, "utf8")) as { programs?: Record<string, { id?: unknown }> };
    const ids = Object.values(m.programs ?? {}).map((p) => p?.id).filter((v): v is string => typeof v === "string" && B58.test(v));
    cache.set(file, { mtimeMs: st.mtimeMs, ids });
    return ids;
  } catch { return []; }
}

export function leanGpaPrograms(env: Record<string, string | undefined> = process.env): string[] {
  if (env.NEXT_PUBLIC_PERCOLATOR_ENGINE?.trim().toLowerCase() !== "lean") return [];
  const out = new Set<string>();
  const file = env.LEAN_STACK_MANIFEST?.trim();
  if (file) for (const id of fromManifest(file)) out.add(id);
  for (const id of (env.LEAN_PROGRAM_IDS ?? "").split(",").map((s) => s.trim())) if (B58.test(id)) out.add(id);
  return [...out];
}

/**
 * Lean engine only (every non-Lean deployment: nothing changes, both env lists are unset).
 * One idle /lean page asks the proxy for ~35 program-wide scans a minute, and the free public devnet endpoint allows 10 per 10 s per IP and sheds a
 * third of ALL calls, so the page was rate limited into an unusable state (hosted-devnet walk): the launcher stayed disabled behind a one-off load error.
 *  - `LEAN_GPA_SLOW_PROGRAMS` (comma list of program ids): a `getProgramAccounts` scan of such a program is cached 15 s (`LEAN_GPA_SLOW_TTL_MS`, 1.5 s < x <= 120 s)
 *    when it returned something. Never list the Core program: a balance must follow a trade within ~2 s.
 *  - `LEAN_STATIC_ACCOUNTS` (comma list): `getAccountInfo` of a configuration account that does not change in normal use (launcher cfg, feed registry, relay root,
 *    custody / LTV / tranche pins) is cached 60 s.
 *  - For both, a failed upstream call is answered with the last good answer when it is at most `LEAN_STALE_IF_ERROR_MS` old (default 10 min, max 1 h): the
 *    user sees the market list and the form instead of an error. An EMPTY scan result is never cached long (it may be the record a flow is waiting for).
 */
export interface LeanReadPolicy { ttlMs: number; staleMs: number }
const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
export function leanReadPolicy(req: { method?: string; params?: unknown }, env: Record<string, string | undefined> = process.env): LeanReadPolicy | null {
  if (!Array.isArray(req.params) || typeof req.params[0] !== "string") return null;
  const target = req.params[0];
  let ttlMs: number;
  if (req.method === "getProgramAccounts" && list(env.LEAN_GPA_SLOW_PROGRAMS).includes(target)) {
    const ms = Number(env.LEAN_GPA_SLOW_TTL_MS ?? 15_000); ttlMs = Number.isFinite(ms) && ms > 1_500 && ms <= 120_000 ? ms : NaN;
  } else if (req.method === "getAccountInfo" && list(env.LEAN_STATIC_ACCOUNTS).includes(target)) ttlMs = 60_000;
  else return null;
  if (!Number.isFinite(ttlMs)) return null;
  const st = Number(env.LEAN_STALE_IF_ERROR_MS ?? 600_000);
  return { ttlMs, staleMs: Number.isFinite(st) && st >= 0 && st <= 3_600_000 ? st : 600_000 };
}
export const isEmptyGpa = (data: unknown): boolean => { const r = (data as { result?: unknown } | null)?.result; if (r && typeof r === "object" && (r as { value?: unknown }).value === null) return true; return Array.isArray(r) ? r.length === 0 : !!r && typeof r === "object" && Array.isArray((r as { value?: unknown }).value) && ((r as { value: unknown[] }).value.length === 0); };
