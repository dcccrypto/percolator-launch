/** Token search with the verdict for each result (GET /api/lean/tokens). */
import { collectFacts, isMint, jupSearch, type Fetch, type JupToken } from "./collect";
import { judge, type RuleConfig } from "./rules";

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
  const facts = await collectFacts(mints, f, found, query, true);
  return facts.map((t) => {
    const v = judge(t, cfg, now);
    return {
      mint: t.mint, symbol: t.symbol, name: t.name, icon: t.icon, decimals: t.spl?.decimals ?? null, priceUsd: t.jupPriceUsd,
      liquidityUsd: Math.floor(v.liquidityUsd), holders: t.holders, ageHours: v.ageHours === null ? null : Math.floor(v.ageHours),
      check: { status: v.status, tier: v.tier, flags: v.flags, reasons: v.reasons },
    };
  });
}
