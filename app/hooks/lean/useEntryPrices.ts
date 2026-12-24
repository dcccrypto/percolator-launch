"use client";

/**
 * Entry prices of the wallet's open positions, from its fills in the indexer. One rule for every place that shows one: rather a dash than a wrong price. Needed for a price:
 *  - only rows of THIS wallet (a cached answer can still be the previous wallet's);
 *  - an indexer that says it is complete: not behind, nothing skipped, a recent pass;
 *  - fills that add up to the size on chain (`averageEntry`);
 *  - after every change of the position seen in this session, that many new fills: closing and opening the same size again adds up with the old fills too.
 */
import { useCallback, useMemo, useRef } from "react";
import useSWR from "swr";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { FILLS_LIMIT, averageEntry, netOf } from "@/lib/engine/entry";
import { useIndexerTrades, type IndexerTrade } from "./useLeanIndexer";

/** a pass older than this may miss the newest fills (a pass takes well under a minute) */
export const MAX_PASS_AGE_S = 180;
export function indexerComplete(h: unknown): boolean {
  const x = h as { status?: unknown; behind?: unknown; skippedSignatures?: unknown; lastPassAgeSec?: unknown } | null | undefined;
  return !!x && x.status === "ok" && x.behind === false && x.skippedSignatures === 0 && typeof x.lastPassAgeSec === "number" && x.lastPassAgeSec <= MAX_PASS_AGE_S;
}

/** counts the changes of each position against the fills that came in since the two last agreed */
export class FillGate {
  private seen = new Map<string, { held: bigint; base: number | null; changes: number }>();
  /** true = the fills are not older than the position. `count` / `net`: this market's fills; null while they are not loaded */
  caughtUp(key: string, held: bigint, count: number | null, net: bigint | null): boolean {
    let s = this.seen.get(key);
    if (!s) { if (held === 0n) return true; s = { held, base: null, changes: 0 }; this.seen.set(key, s); }
    if (held !== s.held) { s.held = held; s.changes++; }
    if (count === null || net !== held || count < (s.base ?? 0) + s.changes) return false;
    s.base = count; s.changes = 0;
    return true;
  }
  /** positions of this wallet that are gone from the chain's answer */
  flat(wallet: string, open: ReadonlySet<string>): void {
    for (const [k, s] of this.seen) if (k.startsWith(`${wallet}:`) && !open.has(k.slice(wallet.length + 1)) && s.held !== 0n) { s.held = 0n; s.changes++; }
  }
}
const gate = new FillGate();

/** `open`: signed contracts by market; undefined while the account is not read. */
export function useEntryPrices(wallet: string | null, open: ReadonlyMap<string, bigint> | undefined): (market: string) => bigint | null {
  const holds = !!wallet && !!open?.size, base = indexerUrl();
  const waiting = useRef(true); // ask often only while a price is missing
  const { rows } = useIndexerTrades({ trader: holds ? wallet : null, limit: FILLS_LIMIT }, waiting.current ? 15_000 : 60_000);
  const { data: health } = useSWR(holds && base ? `${base}/health` : null, async (u: string) => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()) as unknown; }, { refreshInterval: 60_000, dedupingInterval: 30_000, revalidateOnFocus: true });
  const complete = indexerComplete(health);
  // a list that may be cut proves nothing, and one with a row of another wallet is the previous wallet's answer
  const fills = useMemo((): IndexerTrade[] | null => (!rows || rows.length >= FILLS_LIMIT || rows.some((r) => r.trader !== wallet) ? null : rows), [rows, wallet]);
  const prices = useMemo(() => {
    const out = new Map<string, bigint>();
    if (!wallet || !open) return out;
    gate.flat(wallet, new Set(open.keys()));
    for (const [market, held] of open) {
      const mine = fills?.filter((f) => f.slab_address === market) ?? null;
      if (!gate.caughtUp(`${wallet}:${market}`, held, mine ? mine.length : null, mine ? netOf(mine, market) : null) || !complete || !mine) continue;
      const e = averageEntry(mine, market, held);
      if (e !== null) out.set(market, e);
    }
    return out;
  }, [wallet, open, fills, complete]);
  waiting.current = prices.size < (open?.size ?? 0);
  return useCallback((market: string) => prices.get(market) ?? null, [prices]);
}
