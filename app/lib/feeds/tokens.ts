/** Token search with the verdict for each result (GET /api/lean/tokens). */
import { collectFacts, isMint, jupByMints, jupSearch, jupTrending, knownByName, UpstreamError, type Fetch, type JupToken } from "./collect";
import { knownStays, markOf, type Mark } from "./owners";
import { judge, seenBy, unlooked, type Look, type RuleConfig, type TokenFacts } from "./rules";
import { SOL_MINT, USDC_MINT, USDT_MINT, type DexCode } from "./user-policy";
import { liqDampener } from "@/lib/trending-tokens";

const POOL_NAMES: Record<DexCode, string> = { wp: "Orca", rc: "Raydium", r4: "Raydium", rl: "Raydium", ps: "PumpSwap", md: "Meteora", m2: "Meteora" };

/** each one costs a request of the caller's share (dex-quota.ts): with six a person can search a dozen times a minute, and what is not checked yet can be picked all the same: the quote looks at it. Whoever wants one further down pastes its address */
export const MAX_RESULTS = 6;
export const MAX_QUERY = 64;

export async function searchTokens(q: string, cfg: RuleConfig, f: Fetch = fetch, now = Date.now(), who?: string) {
  const query = q.trim().slice(0, MAX_QUERY);
  if (!query) return [];
  const by = who ? { share: "rest" as const, who, pasted: true } : undefined;
  // a pasted address is no search by word. When this minute's searches are used up, a verified token is still found by its very name
  const found = isMint(query) ? await jupByMints([query], f, by) : await jupSearch(query, f, who).catch(async (e: unknown) => {
    const known = e instanceof UpstreamError && e.busy ? await knownByName(query, f).catch(() => []) : [];
    if (!known.length) throw e;
    return jupByMints(known.slice(0, MAX_RESULTS), f, by);
  });
  // verified first (stable: Jupiter's own ranking inside each group); a mint is an exact question, so it is answered even when Jupiter does not know it
  const ranked = [...found].sort((a, b) => Number(b.isVerified) - Number(a.isVerified));
  const mints = isMint(query) ? [query] : ranked.slice(0, MAX_RESULTS).map((t: JupToken) => t.id);
  if (!mints.length) return [];
  const facts = await collectFacts(mints, f, found, true, { who });
  return facts.map((t) => resultOf(t, cfg, now));
}

function resultOf(t: TokenFacts, cfg: RuleConfig, now: number) {
  for (const p of t.pools) p.stays ??= knownStays(p.pool, now, markOf(p)); // who owns a pool is not asked for a search, but what is known and still true counts
  const v = judge(t, cfg, now);
  return {
    mint: t.mint, symbol: t.symbol, name: t.name, icon: t.icon, decimals: t.spl?.decimals ?? null, priceUsd: t.jupPriceUsd,
    liquidityUsd: t.busy ? null : Math.floor(v.liquidityUsd), volume24hUsd: typeof t.organicVolume24hUsd === "number" ? Math.floor(t.organicVolume24hUsd) : null, holders: t.holders, topHoldersPct: t.topHoldersPct ?? null, pools: (v.pools ?? []).map((p) => `${POOL_NAMES[p.dex]} ${p.quote}`), ageHours: v.ageHours === null ? null : Math.floor(v.ageHours),
    check: { status: v.status, tier: v.tier, oiCapUsd: v.oiCapUsd, ...(v.testOnly ? { testOnly: v.testOnly } : {}), flags: v.flags, reasons: v.reasons, ...(t.busy ? { later: true } : {}) },
  };
}

/**
 * How the start page orders the tokens that passed: what was traded today, damped for thin pools by the same weight the trending list uses
 * (`liqDampener`), so neither half decides alone. Pools are a gate before this and not a reward here: past the gate, more of them only stops a
 * token whose pools are thin from leading on trading alone. The trading is Jupiter's organic figure, so what it reads as wash trading does not
 * buy a place. A token Jupiter gives no figure for scores 0 and sits at the back rather than dropping out.
 */
export const rankOf = (r: { volume24hUsd: number | null; liquidityUsd: number | null }): number => (r.volume24hUsd ?? 0) * liqDampener(r.liquidityUsd);

/** how many of today's most traded tokens are checked, and how many of those that pass are kept (a launch hides the ones that have a market already) */
export const QUALIFY_CHECKED = 16, QUALIFY_KEPT = 12, OWNERS_LOOK_MS = 12_000;
/**
 * tokens traded a lot today that can have a market right now, judged by the same rule as a search and a launch. `partial` on the answer = not every token could be
 * checked (an outside service failed, or who owns its pools was not found out in time), so tokens may be missing that pass: it is not to be kept as long as a whole look. `unchecked` names them
 */
export async function qualifyingTokens(cfg: RuleConfig, f: Fetch = fetch, now = Date.now(), owners?: (pool: string, mark?: Mark) => Promise<Look>): Promise<ReturnType<typeof resultOf>[] & { partial?: boolean; unchecked?: string[] }> {
  const found = (await jupTrending(f)).filter((t) => !([SOL_MINT, USDC_MINT, USDT_MINT] as string[]).includes(t.id)).slice(0, QUALIFY_CHECKED);
  if (!found.length) return [];
  const facts = await collectFacts(found.map((t) => t.id), f, found, true);
  // what the list offers is not refused on the next page: who owns the pools is looked at here too, for so long. What is not known by then is not offered: the look goes on, and the next list has it
  const open = new Set(owners ? facts : []);
  if (owners) {
    const each = facts.map(async (t) => { for (;;) { const need = unlooked(judge(t, cfg, now), cfg); if (!need.length) return open.delete(t); await Promise.all(need.map(async (p) => { if (!seenBy(p, await owners(p.pool, markOf(p)))) throw new UpstreamError("mainnet RPC: a pool without SOL, USDC or USDT"); })); } });
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(each), new Promise((ok) => { late = setTimeout(ok, OWNERS_LOOK_MS); })]).finally(() => clearTimeout(late));
  }
  const passed = facts.filter((t) => !open.has(t)).map((t) => resultOf(t, cfg, now)).filter((r) => r.check.status === "ok").sort((a, b) => rankOf(b) - rankOf(a)).slice(0, QUALIFY_KEPT)
    .map((r) => ({ ...r, change24h: found.find((t) => t.id === r.mint)?.change24h ?? null }));
  const unchecked = facts.filter((t) => t.unchecked || open.has(t)).map((t) => t.mint);
  return unchecked.length ? Object.defineProperties(passed, { partial: { value: true }, unchecked: { value: unchecked } }) : passed;
}
