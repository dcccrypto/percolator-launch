"use client";

/**
 * Entry prices of the wallet's open positions, from its fills in the indexer. One rule for every place that shows one: rather a dash than a wrong price.
 * Fills that add up to the size on chain are not enough: closing and opening the same size again adds up with the old fills too. So the fills count only when the
 * indexer has them up to the newest transaction of the trading account ON CHAIN, read in this order: that transaction, the indexer's state, the fills.
 * Any write to the account (every trade is one) starts the check again, and until it is through there is no price. This holds after a reload and for trades made elsewhere.
 */
import { useCallback, useMemo } from "react";
import useSWR from "swr";
import type { Connection } from "@solana/web3.js";
import { cleanRows } from "@/components/lean/HistoryPanel";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { FILLS_LIMIT, averageEntry } from "@/lib/engine/entry";
import type { EngineAccount } from "@/lib/engine/types";
import type { IndexerTrade } from "./useLeanIndexer";

/** a pass older than this may miss the newest fills (a pass takes well under a minute) */
export const MAX_PASS_AGE_S = 180;
/** how long a node may list the account's new transaction later than it shows the account's new state */
export const LIST_LAG_MS = 15_000;

interface Health { status?: unknown; behind?: unknown; skippedSignatures?: unknown; lastPassAgeSec?: unknown; newestSlot?: unknown; websocket?: unknown }
export function indexerComplete(h: unknown): boolean {
  const x = h as Health | null | undefined;
  return !!x && x.status === "ok" && x.behind === false && x.skippedSignatures === 0 && typeof x.lastPassAgeSec === "number" && x.lastPassAgeSec <= MAX_PASS_AGE_S;
}

/** changes with every write to the trading account, and with nothing else (no mark, no clock) */
export function accountState(a: Pick<EngineAccount, "capital" | "positions" | "healthState">): string {
  return JSON.stringify(a.healthState?.portfolio ?? [a.capital, a.positions.map((p) => [p.marketAddress, p.side, p.rawSize, p.bookedPnl])], (_k, v: unknown) => (typeof v === "bigint" ? `${v}` : v));
}

export interface FillReads {
  /** newest first */
  signatures: () => Promise<readonly { signature: string; slot: number; err: unknown }[]>;
  health: () => Promise<unknown>;
  trades: () => Promise<unknown>;
}
const last = new Map<string, { state: string; signature: string; waitUntil: number; fills: IndexerTrade[] | null }>();

/** the wallet's fills, newest first, when they are proven to reach the account's newest transaction; null = not (yet) */
export async function provenFills(wallet: string, account: string, state: string, r: FillReads, now: number = Date.now()): Promise<IndexerTrade[] | null> {
  const newest = (await r.signatures()).find((s) => s.err === null);
  if (!newest) return null;
  const was = last.get(account), same = was?.signature === newest.signature;
  if (was && same && was.state === state && was.fills) return was.fills;
  // the account changed but its list of transactions did not: the list is late
  const waitUntil = !was || !same ? 0 : was.state !== state ? now + LIST_LAG_MS : was.waitUntil;
  const is = { state, signature: newest.signature, waitUntil, fills: null as IndexerTrade[] | null };
  last.set(account, is);
  if (now < waitUntil) return null;
  const h = (await r.health()) as Health;
  if (!indexerComplete(h)) return null;
  const j = (await r.trades()) as { trades?: { trader?: unknown }[] }, raw = j?.trades, rows = cleanRows(j) as IndexerTrade[];
  // a list that may be cut, or with a row that cannot be read or is not this wallet's, proves nothing
  if (!Array.isArray(raw) || rows.length !== raw.length || rows.length >= FILLS_LIMIT || raw.some((t) => t.trader !== wallet)) return null;
  // the indexer records oldest first and stops at what it cannot read, so everything before a recorded transaction is there
  if (rows.some((t) => t.tx_signature === newest.signature)) return (is.fills = rows);
  // the newest one is not a fill (a deposit): the indexer must be past it. Without its live feed it may note a new market ahead of older fills.
  return h.websocket !== "down" && typeof h.newestSlot === "number" && h.newestSlot > newest.slot ? rows : null;
}

const getJson = async (u: string): Promise<unknown> => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };

export function useEntryPrices(connection: Connection | undefined, wallet: string | null, account: EngineAccount | null | undefined): (market: string) => bigint | null {
  const base = indexerUrl();
  const state = useMemo(() => (account?.positions.length ? accountState(account) : null), [account]);
  // the state is part of the key: after a write there is no answer until a new one is proven. An answer stays good while the state does, so an error later on changes nothing
  const { data: fills } = useSWR(connection && base && wallet && account && state ? ["lean-entry-fills", wallet, account.address.toBase58(), state] : null, () => provenFills(wallet!, account!.address.toBase58(), state!, {
    signatures: () => connection!.getSignaturesForAddress(account!.address, { limit: 10 }, "confirmed"),
    health: () => getJson(`${base}/health`),
    trades: () => getJson(`${base}/lean/trades?${new URLSearchParams({ trader: wallet!, limit: String(FILLS_LIMIT) })}`),
  }), { refreshInterval: (d) => (d ? 60_000 : 8_000), dedupingInterval: 4_000, revalidateOnFocus: false, onErrorRetry: (_e, _k, _c, again, o) => { setTimeout(() => void again(o), 15_000); } });
  const prices = useMemo(() => {
    const out = new Map<string, bigint>();
    for (const p of fills ? account?.positions ?? [] : []) {
      const e = p.marketAddress ? averageEntry(fills!, p.marketAddress, p.side === "long" ? p.size : -p.size) : null;
      if (e !== null) out.set(p.marketAddress!, e);
    }
    return out;
  }, [account, fills]);
  return useCallback((market: string) => prices.get(market) ?? null, [prices]);
}
