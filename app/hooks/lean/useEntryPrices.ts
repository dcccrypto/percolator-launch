"use client";

/**
 * Entry prices of the wallet's open positions, from its fills in the indexer. One rule for every place that shows one: rather a dash than a wrong price.
 * Fills that add up to the size on chain are not enough: closing and opening the same size again adds up with the old fills too. So the fills count only when the
 * indexer has them up to the newest transaction of the trading account ON CHAIN, read in this order: that transaction, the indexer's state, the fills. A fill it saw but
 * could not read (it says which accounts) means the fills cannot be trusted.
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
  /** the indexer's events of one kind, or of this wallet; newest first */
  events: (f: { kind: string } | { actor: string }) => Promise<unknown>;
}
/** events asked for; a list this long may be cut */
export const EVENTS_LIMIT = 1000;
interface Event { signature?: unknown; kind?: unknown; detail?: { portfolios?: unknown } | null }
const eventsOf = (j: unknown): Event[] | null => { const e = (j as { events?: unknown } | null)?.events; return Array.isArray(e) ? (e as Event[]) : null; };
const last = new Map<string, { state: string; signature: string; waitUntil: number; fills: IndexerTrade[] | null; tries: number }>();
/** ms until the next look: a proven answer once a minute; else soon at first (a new trade is indexed within seconds), then once a minute too */
export const nextLook = (account: string, state: string, proven: boolean): number => { const l = last.get(account); return proven || (l?.state === state && l.tries > 6) ? 60_000 : 8_000; };

/** a list that may be cut, or with a row that cannot be read or is not this wallet's, proves nothing */
function readRows(j: unknown, wallet: string): IndexerTrade[] | null {
  const raw = (j as { trades?: { trader?: unknown }[] } | null)?.trades, rows = cleanRows(j) as IndexerTrade[];
  return !Array.isArray(raw) || rows.length !== raw.length || rows.length >= FILLS_LIMIT || raw.some((t) => t.trader !== wallet) ? null : rows;
}

/** the wallet's fills, newest first, when they are proven to reach the account's newest transaction; null = not (yet) */
export async function provenFills(wallet: string, account: string, state: string, r: FillReads, now: number = Date.now()): Promise<IndexerTrade[] | null> {
  const newest = (await r.signatures()).find((s) => s.err === null);
  if (!newest) return null;
  const was = last.get(account), same = was?.signature === newest.signature;
  if (was && same && was.state === state && was.fills) return was.fills;
  // the account changed but its list of transactions did not: the list is late
  const waitUntil = !was || !same ? 0 : was.state !== state ? now + LIST_LAG_MS : was.waitUntil;
  const is = { state, signature: newest.signature, waitUntil, fills: null as IndexerTrade[] | null, tries: same && was?.state === state ? was!.tries + 1 : 1 };
  last.set(account, is);
  if (now < waitUntil) return null;
  const h = (await r.health()) as Health;
  if (!indexerComplete(h)) return null;
  let rows = readRows(await r.trades(), wallet);
  if (!rows) return null;
  // the indexer records oldest first and stops at what it cannot fetch, so everything before a recorded transaction has been seen
  let keep = rows.some((t) => t.tx_signature === newest.signature);
  // else the newest one is not a fill: the indexer is past it (without its live feed it may note a new market ahead of older fills) ...
  if (!keep && !(h.websocket === "up" && typeof h.newestSlot === "number" && h.newestSlot > newest.slot)) {
    // ... or it is a deposit or a withdrawal the indexer has recorded: then the fills are read again, after that record
    if (!eventsOf(await r.events({ actor: wallet }))?.some((e) => e.signature === newest.signature && e.kind !== "fill" && e.kind !== "unresolved_fill")) return null;
    rows = readRows(await r.trades(), wallet); keep = true;
  }
  // last, so that it is no older than the fills: a fill of this account that the indexer saw but could not read has no row
  const unread = eventsOf(await r.events({ kind: "unresolved_fill" }));
  if (!unread || unread.length >= EVENTS_LIMIT || unread.some((e) => { const p = e.detail?.portfolios; return !Array.isArray(p) || p.includes(account); })) return null;
  if (keep) is.fills = rows;
  return rows;
}

const getJson = async (u: string): Promise<unknown> => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };

export function useEntryPrices(connection: Connection | undefined, wallet: string | null, account: EngineAccount | null | undefined): (market: string) => bigint | null {
  const base = indexerUrl();
  const state = useMemo(() => (account?.positions.length ? accountState(account) : null), [account]);
  const who = account && state ? account.address.toBase58() : null;
  // one function for one state: SWR starts its timer again whenever this changes, and calls it without an account too
  const next = useCallback((d: unknown) => (who && state ? nextLook(who, state, !!d) : 0), [who, state]);
  // the state is part of the key: after a write there is no answer until a new one is proven. A failed request later on does not take a proven answer away
  const { data: fills } = useSWR(connection && base && wallet && who && state ? ["lean-entry-fills", wallet, who, state] : null, () => provenFills(wallet!, who!, state!, {
    signatures: () => connection!.getSignaturesForAddress(account!.address, { limit: 10 }, "confirmed"),
    health: () => getJson(`${base}/health`),
    trades: () => getJson(`${base}/lean/trades?${new URLSearchParams({ trader: wallet!, limit: String(FILLS_LIMIT) })}`),
    events: (f) => getJson(`${base}/lean/events?${new URLSearchParams({ ...f, limit: String(EVENTS_LIMIT) })}`),
  }), { refreshInterval: next, dedupingInterval: 4_000, revalidateOnFocus: false, onErrorRetry: (_e, _k, _c, again, o) => { setTimeout(() => void again(o), 15_000); } });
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
