/** The first rows of the start page of /create as the <head> script writes them (components/lean/app/CreateFrame), said by the server as the page's own list says them. */
import { figureText } from "@/components/lean/kit/figures";
import { FLAG_WORDS } from "./client";
import type { Flag } from "./user-policy";

/** as many as the create page shows */
export const EARLY_TOKENS = 4;
export interface EarlyToken { /** mint */ m: string; /** symbol */ s: string; /** the words of warning */ w: string; /** price */ p: string; /** 24 h change, and which way */ c: string; d: "up" | "down" | ""; /** in the pools */ l: string; /** traded today */ v: string }
interface Row { mint: string; symbol: string; priceUsd: number | null; change24h?: number | null; liquidityUsd: number | null; volume24hUsd?: number | null; check: { status: string; flags: readonly Flag[] }; priceAt?: number }

/** only rows the caller knows to have no market: the app's own list leaves out a token that has one */
export function earlyTokens(rows: readonly Row[]): EarlyToken[] {
  return rows.filter((t) => t.check.status === "ok").slice(0, EARLY_TOKENS).map((t) => {
    // a price of an earlier look is left to the page, which says its time
    const c = t.change24h == null || t.priceAt !== undefined ? "" : figureText("change", t.change24h);
    return {
      m: t.mint, s: t.symbol, w: t.check.flags.map((f) => FLAG_WORDS[f]).filter(Boolean).join(", "),
      p: t.priceUsd === null || t.priceAt !== undefined ? "" : `$${figureText("price", t.priceUsd)}`,
      c, d: c.startsWith("+") ? "up" : c.startsWith("-") ? "down" : "",
      l: t.liquidityUsd === null ? "" : figureText("money", t.liquidityUsd, { short: true, whole: true }),
      v: t.volume24hUsd == null ? "" : `${figureText("money", t.volume24hUsd, { short: true, whole: true })} traded`,
    };
  });
}
