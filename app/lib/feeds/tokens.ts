/** Token search with the verdict for each result (GET /api/lean/tokens). */
import { collectFacts, isMint, jupSearch, type Fetch, type JupToken } from "./collect";
import { judge, type RuleConfig } from "./rules";
import type { DexCode } from "./user-policy";

const POOL_NAMES: Record<DexCode, string> = { wp: "Orca", rc: "Raydium", r4: "Raydium", rl: "Raydium", ps: "PumpSwap", md: "Meteora", m2: "Meteora" };

export const MAX_RESULTS = 10;
export const MAX_QUERY = 64;

export async function searchTokens(q: string, cfg: RuleConfig, f: Fetch = fetch, now = Date.now()) {
  const query = q.trim().slice(0, MAX_QUERY);
  if (!query) return [];
  const found = await jupSearch(query, f);
  // verified first (stable: Jupiter's own ranking inside each group); a mint is an exact question, so it is answered even when Jupiter does not know it
  const ranked = [...found].sort((a, b) => Number(b.isVerified) - Number(a.isVerified));
  const mints = isMint(query) ? [query] : ranked.slice(0, MAX_RESULTS).map((t: JupToken) => t.id);
  if (!mints.length) return [];
  const facts = await collectFacts(mints, f, found, true);
  return facts.map((t) => {
    const v = judge(t, cfg, now);
    return {
      mint: t.mint, symbol: t.symbol, name: t.name, icon: t.icon, decimals: t.spl?.decimals ?? null, priceUsd: t.jupPriceUsd,
      liquidityUsd: Math.floor(v.liquidityUsd), holders: t.holders, topHoldersPct: t.topHoldersPct ?? null, pools: (v.pools ?? []).map((p) => `${POOL_NAMES[p.dex]} ${p.quote}`), ageHours: v.ageHours === null ? null : Math.floor(v.ageHours),
      check: { status: v.status, tier: v.tier, oiCapUsd: v.oiCapUsd, spreadBps: v.spreadBps, flags: v.flags, reasons: v.reasons },
    };
  });
}
