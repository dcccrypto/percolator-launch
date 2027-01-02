/** A wallet's trades: which of them a filter shows, and the same rows as a file for a spreadsheet. A number whose unit is not known is left empty, never guessed. */
import type { Per } from "@/lib/engine/per-token";
import { formatUnits } from "@/lib/engine/units";

export interface TradeLike { slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; kind?: string; created_at?: string; tx_signature: string | null }
export type TradeWhat = "all" | "long" | "short" | "ended";
/** what happened when it was not an order of the person */
export const kindOf = (t: Pick<TradeLike, "kind" | "is_liquidation">): "liquidated" | "market ended" | null => (t.kind === "wind_down_close" ? "market ended" : t.is_liquidation ? "liquidated" : null);
export const shownTrades = <T extends TradeLike>(rows: readonly T[], f: { market: string | null; what: TradeWhat }): T[] =>
  rows.filter((t) => (!f.market || t.slab_address === f.market) && (f.what === "all" || (f.what === "ended" ? kindOf(t) !== null : t.side === f.what && kindOf(t) === null)));

export interface TradeName { name: string; /** tokens in one unit of the market; null = not known */ per: Per }
/** quotes a cell, and keeps a spreadsheet from reading a token's name as a formula */
const cell = (v: string): string => { const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const dec = (v: number): string => (v === 0 ? "0" : v.toFixed(Math.min(18, Math.max(2, 8 - Math.floor(Math.log10(Math.abs(v)))))).replace(/\.?0+$/, ""));
export function tradesCsv(rows: readonly TradeLike[], named: (market: string) => TradeName): string {
  const head = ["time (UTC)", "market", "side", "what", "tokens", "price (USDC)", "value (USDC)", "transaction", "market address"];
  const line = (t: TradeLike) => {
    const n = named(t.slab_address), size = t.size === null ? null : BigInt(t.size) < 0n ? -BigInt(t.size) : BigInt(t.size);
    const tokens = size === null || n.per === null ? "" : formatUnits(size * n.per, 6, 6).replace(/,/g, "");
    const price = t.price === null || n.per === null ? "" : dec(t.price / Number(n.per));
    const value = size === null || t.price === null ? "" : ((Number(size) / 1e6) * t.price).toFixed(2);
    return [t.created_at ?? "", cell(n.name), /* the side on a market's end is the closing trade's, not the person's */ t.kind === "wind_down_close" ? "closed" : t.side ?? "", kindOf(t) ?? "trade", tokens, price, value, t.tx_signature ?? "", t.slab_address];
  };
  return [head, ...rows.map(line)].map((r) => r.join(",")).join("\r\n");
}
