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
