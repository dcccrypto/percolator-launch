/**
 * Other-market legs of an RC order.
 *
 * Core's Trade (the RC's op 1 calls it, mode 4) refuses with stalePortfolioLeg (122) unless EVERY open leg (active, not flat) of BOTH portfolios was
 * refreshed in the current slot and its Market is among the instruction's trailing accounts (Kernels.lean `checkAllLegsFreshLoop` :387-403 and
 * `verifyLegFreshAgainstMkt` :296-336, Core a653dcf). The RC forwards its trailing accounts to Core but sends no RefreshLeg of its own, and the SDK's
 * `withLegRefresh` only recognises Core instructions, so a trader with a position in market A who orders in market B was refused on every try.
 *
 * `withRcFreshLegs` puts one RefreshLeg (Core op 10) in front of each RC trade for every open leg of the taker and of the LP that sits on another
 * market, and makes sure each of those Markets rides along as a trailing account. The refreshes run in the same transaction (same slot) as the trade.
 * RefreshLeg checks no oracle age (TradeAndLiqOps.lean:87-90), so a market whose price is old does not block an order elsewhere.
 * It accepts only ACTIVE and WINDDOWN markets (:85): a leg on a RESOLVED or TOMBSTONED market cannot be refreshed and has to be settled first.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { IX, STATUS, openLegs, parseMarket, refreshLeg, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";

/** the RC takes at most 8 trailing markets after its 12 fixed accounts (Companions/RiskController.lean handleTrade n <= 20, cpiTrade nTrail <= 8) */
export const MAX_TRAILING_MARKETS = 8;
/** RC op 1 (Trade): data[0] */
const RC_OP_TRADE = 1;
/** fixed account positions of an RC trade: cfg 0, percolator 1, dex 2, market 3, lp 4, rxL 5, rxS 6, rcPda 7, taker 8, owner 9, rec 10, system 11, then the markets */
const K = { dex: 2, market: 3, lp: 4, taker: 8, firstMarket: 12 } as const;

export const CLOSED_MARKET_LEG_TEXT = "You hold a position on a market that has closed. Close or settle that position first: until then orders on other markets cannot go through.";
export class ClosedMarketLegError extends Error {
  constructor(readonly market: PublicKey) { super(CLOSED_MARKET_LEG_TEXT); this.name = "ClosedMarketLegError"; }
}

export const isRcTrade = (ix: TransactionInstruction, rcProgram: PublicKey): boolean =>
  ix.programId.equals(rcProgram) && ix.data.length >= 24 && ix.data[0] === RC_OP_TRADE && ix.keys.length >= K.firstMarket;

/**
 * `ixs` with RefreshLeg inserted before every RC trade in it and the markets of the legs appended to that trade's trailing accounts.
 * `strict` (an order that opens or adds): a leg on a RESOLVED / TOMBSTONED market throws ClosedMarketLegError before anything is sent.
 * Not strict (a reduction or a close): such a leg is left out of the refreshes (a RefreshLeg on it would fail the whole transaction); if Core still
 * needs it the order is refused 122 and the caller says so.
 * Returns the same array when there is no RC trade in it.
 */
export async function withRcFreshLegs(ctx: AddonsContext, ixs: TransactionInstruction[], opts: { strict: boolean }): Promise<TransactionInstruction[]> {
  const rc = ctx.dep.risk?.program;
  if (!rc || !ixs.some((ix) => isRcTrade(ix, rc))) return ixs;
  const percolator = ctx.lean.deployment.programs.percolator;
  const books = new Map<string, Portfolio | null>();
  const book = async (k: PublicKey) => { const s = k.toBase58(); if (!books.has(s)) books.set(s, await ctx.lean.client.getPortfolio(k)); return books.get(s)!; };
  // which of the markets can be refreshed at all: one read of the Market accounts (only when an RC trade has another open leg)
  const status = new Map<string, number>();
  const readStatus = async (ms: PublicKey[]) => {
    const need = ms.filter((m) => !status.has(m.toBase58()));
    if (!need.length) return;
    const infos = await ctx.conn.getMultipleAccountsInfo(need, "confirmed");
    need.forEach((m, i) => { const info = infos[i]; status.set(m.toBase58(), info ? parseMarket(Buffer.from(info.data)).status : STATUS.TOMBSTONED); });
  };
  const refreshed = new Set<string>(); // `${market}:${portfolio}` already refreshed earlier in this list (an RC trade does not stale another market's leg)
  const out: TransactionInstruction[] = [];
  for (const ix of ixs) {
    if (!isRcTrade(ix, rc)) { out.push(ix); continue; }
    const own = ix.keys[K.market].pubkey, dex = ix.keys[K.dex].pubkey;
    const holders = [ix.keys[K.taker].pubkey, ix.keys[K.lp].pubkey];
    const legs: { portfolio: PublicKey; market: PublicKey }[] = [];
    for (const h of holders) {
      const p = await book(h);
      if (!p) throw new Error(h.equals(holders[0]) ? "trading account not found" : "the market's liquidity account was not found");
      for (const l of openLegs(p)) if (!l.market.equals(own)) legs.push({ portfolio: h, market: l.market });
    }
    if (!legs.length) { out.push(ix); continue; }
    const markets = [...new Map(legs.map((l) => [l.market.toBase58(), l.market])).values()];
    await readStatus(markets);
    const closed = (m: PublicKey) => { const s = status.get(m.toBase58()); return s === STATUS.RESOLVED || s === STATUS.TOMBSTONED; };
    if (opts.strict) { const c = markets.find(closed); if (c) throw new ClosedMarketLegError(c); }
    for (const l of legs) {
      const tag = `${l.market.toBase58()}:${l.portfolio.toBase58()}`;
      if (refreshed.has(tag) || closed(l.market)) continue;
      refreshed.add(tag);
      out.push(refreshLeg(percolator, { dex, market: l.market, portfolio: l.portfolio }));
    }
    // the trailing markets: every one of those legs' Markets (the taker's are normally there already)
    const present = new Set(ix.keys.slice(K.firstMarket).map((k) => k.pubkey.toBase58()));
    const add = markets.filter((m) => !present.has(m.toBase58()));
    if (present.size + add.length > MAX_TRAILING_MARKETS) throw new Error(`You and this market's liquidity hold positions on ${present.size + add.length} other markets. Trading here works with at most ${MAX_TRAILING_MARKETS} other open markets: close one first.`);
    out.push(add.length ? new TransactionInstruction({ programId: ix.programId, data: ix.data, keys: [...ix.keys, ...add.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }))] }) : ix);
  }
  return out;
}

void IX; // (the op numbers are the SDK's: refreshLeg builds Core op 10)
