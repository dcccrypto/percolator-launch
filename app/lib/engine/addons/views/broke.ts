/**
 * An account that owes more than it has. Core refreshes no such account (107), so in a market that is ending none of the steps behind a refresh work for it either; its position leaves by
 * Core's LiquidatePortfolio (op 12), which anybody may send. In a market that still trades that is left to the keeper: what the buffer has to pay there can end the market for everybody.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { STATUS, liquidatePortfolio, marketsOf, simulateRefresh, simulateLiquidate, type Market, type Portfolio } from "@percolator/lean";

type Markets = ReadonlyMap<string, Market>;
export interface Written { ix: TransactionInstruction; book: Portfolio; markets: ReadonlyMap<string, Market> }
/** the step that takes the broke position in `market` away, and what the accounts look like after it. null: the account is not broke, or the step would touch a market that is not ending */
export function writeOff(core: PublicKey, a: { dex: PublicKey; address: PublicKey; market: PublicKey; book: Portfolio; markets: Markets; slot: bigint }): Written | null {
  const was = simulateRefresh(a.book, a.markets, a.slot); if (was.ok || was.code !== 107) return null;
  const r = simulateLiquidate(a.book, a.markets, a.slot);
  if (!r.ok || !r.closed.some((m) => m.equals(a.market)) || r.closed.some((m) => a.markets.get(m.toBase58())?.status !== STATUS.WINDDOWN)) return null;
  return { ix: liquidatePortfolio(core, { dex: a.dex, portfolio: a.address, markets: marketsOf(a.book).map((m) => m.market) }), book: r.portfolio, markets: r.markets };
}
