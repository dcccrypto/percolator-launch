"use client";

/**
 * Building blocks shared by the Lean pages: market list rows, the positions and the
 * trade-history table. Every number comes from lib/engine (adapter reads, add-on views) or the indexer; nothing here builds an instruction.
 */
import { perEightHours } from "@/lib/engine/slot-time";
import { useMemo, type FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { drawn } from "@/lib/engine/addons/views/known-names";
import { closedMarketsOf, feedUnchecked, listIncomplete, type MarketItem, sameRead, asideOf } from "@/lib/engine/addons/views/read";
import { endSlots } from "@/lib/engine/addons/seat/way-out";
import type { Own } from "@/lib/engine/addons/views/opening-stake";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { pctOfE6 } from "@/lib/engine/addons/views/funding";
import { stageLine } from "@/lib/engine/addons/views/enable";
import type { EnginePosition } from "@/lib/engine/types";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { sinceEntry } from "@/lib/engine/entry";
import { sinceRead, useLivePrices, type Live } from "@/hooks/lean/addons/useLivePrice";
import { seatBook, seatEntry } from "@/lib/engine/addons/seat/entry";
import { pnlParts, type PnlParts } from "@/lib/engine/addons/seat/pnl";
import { pnlText, pnlTone } from "./PositionCells";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "./LeanAppProvider";
import { offeredInOrder, openInterestNotional } from "@/lib/engine/market-heads";
import { useIndexerEvents, useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { tokensPer, type Per } from "@/lib/engine/per-token";

/* ------------------------------------------------------------------ markets */

export const STATUS_TEXT: Record<MarketGroup, string> = { live: "Trading", pending: "Not trading yet", ended: "Ended" };

export function statusOf(it: MarketItem): { group: MarketGroup; text: string } {
  const group = marketGroup(it);
  if (group === "pending" && it.trading) return { group, text: it.trading.stage === "no-liquidity" ? "Empty vault" : "Setting up" };
  // a market with no live price is "Paused" (the same word as the Markets filter); "Closes only" is for a market the operator halted, or a user token's that opening is paused on
  if (group === "live" && (it.halted || openBlockLine(it))) return { group, text: (it.halted && isMarketStale(it)) || it.priceCheck === "old" || it.priceCheck === "no-price" ? "Paused" : "Closes only" };
  return { group, text: STATUS_TEXT[group] };
}

export const StatusBadge: FC<{ it: MarketItem }> = ({ it }) => {
  const s = statusOf(it);
  const color = s.group === "live" ? (it.halted || openBlockLine(it) ? "var(--warning)" : "var(--long)") : s.group === "pending" ? "var(--text-secondary)" : "var(--text-dim)";
  return (
    <span data-testid="market-status" data-group={s.group} className="inline-flex items-center gap-1.5 text-label" style={{ color }} title={it.trading ? stageLine(it.trading) : undefined}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{s.text}
    </span>
  );
};

export const FUNDING_SAYS = "Who pays whom, as a share of the position's size";
/** funding per 8 h (or per hour), in the one way it is worded: who pays, then how much. A sign alone does not say it. "–" when the market has no live funding */
export function fundingText(it: MarketItem, hours: 1 | 8 = 8): string {
  if (it.funding.kind !== "relay") return "–";
  const r = perEightHours(it.funding.rateE6), a = (r < 0n ? -r : r) / (hours === 1 ? 8n : 1n);
  return `${a === 0n ? "" : r > 0n ? "longs pay " : "shorts pay "}${pctOfE6(a, hours === 1 ? 4 : 3)}`;
}

export const maxLevText = (it: MarketItem): string => {
  if (it.opening) return "–";
  if (it.limits) return `${(Number(it.limits.maxLevX100) / 100).toFixed(it.limits.maxLevX100 % 100n === 0n ? 0 : 1)}×`;
  if (it.margins && it.margins.imBps > 0n) return `${Math.floor(10_000 / Number(it.margins.imBps))}×`;
  return "–";
};
/** what traders hold on each side. The pool takes the other side of the difference: with it in, both would always be the same */
export const openInterestSides = (it: MarketItem): { long: bigint; short: bigint } | null =>
  it.limits ? { long: (it.limits.usersLong * it.markPrice) / 1_000_000n, short: (it.limits.usersShort * it.markPrice) / 1_000_000n } : null;
/** traded in the last 24 h; "–" when the history could not be read */
export const volumeText = (v: number | null): string => (v === null ? "–" : `$${Math.round(v).toLocaleString("en-US")}`);
export { openInterestNotional };

/**
 * The market list in the order a trader wants it: tradable, setting up, ended; in each the most active first (traded in 24 h plus what is open now). Test markets of a deployment with
 * token markets are left out (lib/engine/offer.ts); `items` still has them, so a direct link works. Without token markets the deployment's own come first.
 */
/** `early`: also what the page's file says while the live list is on its way (`isEarly`): for pages that show markets, not for those that say what a wallet has */
export function useOrderedMarkets(early = false) {
  const read = useLeanMarkets(), app = useLeanApp(), { wallet } = useLeanAccount(), { volumeOf } = useIndexStats();
  // a live list that lost markets to a refused read is not shown in place of a fuller one
  const isEarly = early && !!read.early && (!read.items || (listIncomplete(read.items) && read.early.length > read.items.length));
  // what the live list does have wins over the saved one, entry by entry: a market that was read, with what the wallet holds there, is never swapped for its saved copy
  const live = useMemo(() => new Set((read.items ?? []).map((x) => x.address.toBase58())), [read.items]);
  const merged = useMemo(() => (isEarly && read.items?.length ? sameRead(read.items, [...read.items, ...read.early!.filter((x) => !live.has(x.address.toBase58()))]) : read.early), [isEarly, read.items, read.early, live]);
  const m = isEarly ? { ...read, items: merged } : read, tokenMarkets = !!app.addons.caps?.tokenMarkets || (isEarly && !!read.earlyTokenMarkets);
  const ordered = useMemo(() => offeredInOrder(m.items ?? [], { tokenMarkets, wallet, volumeOf }), [m.items, tokenMarkets, wallet, volumeOf]);
  /** a market by its address: also one that is on no list, which only its address opens */
  const at = (k: string | null | undefined): MarketItem | undefined => m.items?.find((x) => x.address.toBase58() === k) ?? asideOf(read.items, k) ?? asideOf(read.early, k);
  return { ...m, isEarly, ordered, at, nameOf: (it: MarketItem) => drawn(it, m.items), fromLive: (it: MarketItem) => !isEarly || live.has(it.address.toBase58()) || !!asideOf(read.items, it.address.toBase58()) };
}

/** a part of the wallet's money could not be read: a market says so itself, or the list is short of markets it may be in. Nothing is then said to be zero or none */
export const walletUnread = (items: readonly MarketItem[] | undefined, wallet: string | null | undefined, only?: string): boolean =>
  !!items && (items.some((x) => x.walletUnknown && (!only || x.address.toBase58() === only)) || (!!wallet && (listIncomplete(items) || feedUnchecked(items, only ?? wallet))));

/* ------------------------------------------------------------------ positions */

export interface PositionRow { key: string; item: MarketItem | null; name: string; side: "long" | "short"; size: bigint | null; notional: bigint; pnl: bigint | null; mm: bigint | null; core: EnginePosition | null; health: LegHealth | null; /** average fill price, when the fills add up to the position */ entry: bigint | null; /** what it is valued at on the page: the live price, or the mark without one. To look at, never an order's input */ live: Live | null; /** profit since entry at that price */ since: { pnl: bigint; bps: bigint } | null; /** a seat's result in its parts: `since` is their net */ parts?: PnlParts | null; /** a seat's leverage, in tenths */ leverX10?: number }

/** the unit of a position: its market's; null = not known */
export const perOfRow = (r: Pick<PositionRow, "item"> | undefined): Per => (r?.item ? tokensPer(r.item) : null);
/** the wallet's open positions: each market item that has one, with the figures of its seat */
export function usePositions(): { rows: PositionRow[] | undefined; markets: ReturnType<typeof useOrderedMarkets>; account: ReturnType<typeof useLeanAccount> } {
  const markets = useOrderedMarkets();
  const account = useLeanAccount();
  const liveOf = useLivePrices(useMemo(() => (markets.items ?? []).filter((it) => !!it.position), [markets.items]));
  const rows = useMemo(() => {
    if (!markets.items) return undefined;
    const out: PositionRow[] = [];
    const entryOf = (l: EnginePosition | null, live: Live | null, it: MarketItem): Pick<PositionRow, "entry" | "since" | "parts" | "live"> => {
      const held = !l ? 0n : l.side === "long" ? l.size : -l.size, entry = it.seat ? seatEntry(it.seat) : null;
      // a list read carries the market apart from the seat; without the market's fee there are no parts to show
      const book = l && it.seat && it.margins ? seatBook(it.seat) : null, parts = book && live ? pnlParts(book, it!.seat!.core?.market ?? it!.coreState, it!.markPrice, it!.margins!.tradeFeeBps, live.state === "live" ? live.px : null) : null;
      if (parts) return { entry, live, parts, since: { pnl: parts.net, bps: parts.paid > 0n ? (parts.net * 10_000n) / parts.paid : 0n } };
      return { entry, live, since: entry !== null && live !== null ? sinceEntry(held, entry, live.px) : null };
    };
    for (const it of markets.items) {
      if (!it.position) continue;
      const leg = it.seat?.account.positions[0] ?? null;
      const live = liveOf(it), gain = sinceRead(leg, live), money = it.seat ? it.seat.account.equity + gain : undefined, worth = leg ? leg.notional + (leg.side === "long" ? gain : -gain) : it.position.notional;
      out.push({ ...(money !== undefined && money > 0n ? { leverX10: Number((worth * 10n + money / 2n) / money) } : {}), key: it.address.toBase58(), item: it, name: markets.nameOf(it), side: it.position.side, size: leg?.size ?? null, notional: worth, pnl: leg?.pnl ?? null, mm: leg?.maintenanceMargin ?? null, core: leg, health: leg?.health ?? null, ...entryOf(leg, live, it) });
    }
    return out;
  }, [markets.items, markets, liveOf]);
  return { rows, markets, account };
}

export { pnlText, pnlTone };


/* ------------------------------------------------------------------ history */

export interface LiquidationRow { signature: string; market: string | null; at?: string; portfolios: string[] }

/** liquidations from the indexer's events (the indexer stores a Core Liquidate it cannot fully resolve as `unresolved_fill` with the victim portfolios) */
/** indexer event kinds a liquidation shows up as: a Core fill the indexer could not pair (detail.op "Liquidate"), and a future dedicated kind */
export const LIQUIDATION_EVENT_KINDS = ["unresolved_fill", "liquidation"] as const;

export function useLiquidations(f: { market?: string | null; portfolio?: string | null; limit?: number }): { rows: LiquidationRow[] | undefined; error: string | null; /** no history indexer on this build: nothing is on its way */ off: boolean } {
  // ask only for the kinds that carry liquidations: the latest N events of every kind push an older liquidation out of the window
  const fills = useIndexerEvents({ market: f.market ?? undefined, kind: LIQUIDATION_EVENT_KINDS[0], limit: f.limit ?? 500 });
  const liqs = useIndexerEvents({ market: f.market ?? undefined, kind: LIQUIDATION_EVENT_KINDS[1], limit: f.limit ?? 500 });
  const ev = { rows: fills.rows && [...fills.rows, ...(liqs.rows ?? [])], error: fills.error };
  const trades = useIndexerTrades({ market: f.market ?? undefined, limit: f.limit ?? 200 });
  const rows = useMemo(() => {
    if (!ev.rows) return undefined;
    const out: LiquidationRow[] = [];
    for (const e of ev.rows) {
      if (out.some((o) => o.signature === e.signature)) continue;
      const op = (e.detail as { op?: unknown } | undefined)?.op;
      if (op !== "Liquidate" && e.kind !== "liquidation") continue;
      const named = (e.detail as { portfolios?: unknown } | undefined)?.portfolios, ps = Array.isArray(named) ? (named.filter((x) => typeof x === "string") as string[]) : e.kind === "liquidation" && e.subject ? [e.subject] : [];
      if (f.portfolio && !ps.includes(f.portfolio) && e.subject !== f.portfolio) continue;
      out.push({ signature: e.signature, market: e.slab_address, at: (e as { block_time?: string }).block_time ?? e.created_at, portfolios: ps });
    }
    for (const t of trades.rows ?? []) if (t.is_liquidation && t.tx_signature && !out.some((o) => o.signature === t.tx_signature)) out.push({ signature: t.tx_signature, market: t.slab_address, at: t.created_at, portfolios: [] });
    return out;
  }, [fills.rows, liqs.rows, trades.rows, f.portfolio]); // eslint-disable-line react-hooks/exhaustive-deps
  return { rows, error: ev.error, off: fills.enabled === false };
}

export const isCreator = (it: MarketItem, w: PublicKey | null): boolean => !!w && !!it.creator && it.creator.equals(w);
/**
 * The wallet launched this market, on the list or off it: what it started it with stays in its insurance fund (views/opening-stake.ts). It is free again when the fund has nothing left to pay for:
 * the market is settled or gone, or it never opened, or it has ended or had no price for a day and no position is open. While an ended market has positions open its fund still pays for their losses.
 * `incomplete`: the read came back short, so "not this wallet's" cannot be told from a record that is missing.
 */
export const holdsOpening = (it: MarketItem | undefined, w: PublicKey | null, incomplete = false): Own => {
  if (!it || !w) return false;
  const by = it.launchedBy ?? it.creator;
  if (by && !by.equals(w)) return false;
  if (it.opening) return "unread"; // made a moment ago on this page: nothing about it is read yet
  // no record names a creator. A list of records can come back short, and the settings made at this wallet's address still say whose market it is
  if (!by && !it.settingsOf?.equals(w)) return incomplete ? "unread" : false;
  const status = it.status ?? STATUS.ACTIVE, m = it.coreState;
  if (status >= STATUS.RESOLVED || it.trading?.stage === "no-risk") return false;
  const none = !!m && !(m.oiLong > 0n || m.oiShort > 0n || m.rawBasisLong > 0n || m.rawBasisShort > 0n || m.activeLegs > 0n);
  if (status !== STATUS.ACTIVE) return none ? false : "ending";
  return none && (it.priceAge ?? it.oracle?.dtSlots ?? 0n) > endSlots() ? false : "runs";
};
/** the same for the address of any market */
export const openingHeld = (items: MarketItem[] | undefined, w: PublicKey | null) => (market: string): Own => {
  if (!items) return "unread";
  const it = items.find((x) => x.address.toBase58() === market) ?? asideOf(items, market);
  if (it) return holdsOpening(it, w, listIncomplete(items));
  if (closedMarketsOf(items).some((c) => c.market.toBase58() === market)) return false;
  return w && listIncomplete(items) ? "unread" : false;
};
/** the wallet can withdraw from this market's liquidity accounts (it is the selected cfg's liquidity authority) */
export const isLpAuth = (it: MarketItem, w: PublicKey | null): boolean => { const a = it.lpAuth ?? it.trading?.lpAuth ?? null; return !!w && !!a && a.equals(w); };
