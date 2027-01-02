/**
 * Per-position health and liquidation price, display only: nothing here builds a transaction. The rule and its rounding are the SDK's (`portfolioHealth`,
 * `liquidationPrice`: a refresh is run on the parsed accounts, then Core's own test). A position can be closed out by others when its margin is not fully locked and
 *   the account (free + locked money + gains not yet paid) is below the total maintenance margin, or
 *   this position (free money + its own lock + its own gain) is below three fifths of its own maintenance margin.
 * An account that owes more than it has free is broke: any of its positions can be closed.
 * Assumed (said in the UI): no funding, the other markets stay where they are.
 */
import { SIDE, STATUS, liquidationPrice, moveCounters, portfolioHealth as sdkHealth, simulateRefresh, type Market, type Portfolio } from "@percolator/lean";
import type { AccountFigure, LegHealth, LegStatus, PortfolioHealth } from "./leg-health-types";

export type { LegStatus, LegHealth, AccountFigure, PortfolioHealth } from "./leg-health-types";
/** a position counts as "near" liquidation when its liquidation price is within this many bps of the mark (10%) */
export const NEAR_LIQUIDATION_BPS = 1000n;

export interface HealthInput { slot: bigint; portfolio: Portfolio; /** by address, base58: every market the portfolio has a place in */ markets: ReadonlyMap<string, Market> }

const max0 = (x: bigint) => (x > 0n ? x : 0n);

export function portfolioHealth(i: HealthInput): PortfolioHealth {
  const p = i.portfolio, h = sdkHealth(p, i.markets, i.slot);
  const r = simulateRefresh(p, i.markets, i.slot), after = r.ok ? r.portfolio : p, mk = r.ok ? r.markets : i.markets;
  const isYoung = (m: Market) => i.slot <= m.lastOracleSlot + m.maxStaleness;
  const gains = after.legs.reduce((s, l) => { const m = mk.get(l.market.toBase58()); return m && m.status === STATUS.ACTIVE && isYoung(m) ? s + l.posPnl : s; }, 0n);
  const account: AccountFigure = { equity: h.equity, maintenance: h.maintenanceMargin, looksFine: h.equity >= h.maintenanceMargin };
  const legs = p.legs.flatMap((l, k): LegHealth[] => {
    if (l.side === SIDE.FLAT || l.rawBasis === 0n) return [];
    const x = h.legs[k], m = i.markets.get(l.market.toBase58())!, now = after.legs.find((y) => y.market.equals(l.market));
    const base = { legIndex: l.index, market: l.market.toBase58(), side: l.side === SIDE.LONG ? "long" as const : "short" as const };
    if (m.status !== STATUS.ACTIVE) return [{ ...base, equity: 0n, maintenance: x.maintenanceMargin, surplus: 0n, liquidatable: false, bankrupt: h.broke, liqPrice: null, liqDistanceBps: null, status: "unknown", unknownReason: "This market is closing: close the position here." }];
    // the figure of the test that is closer to failing: the whole account, or this position against three fifths of its margin
    const own = max0(after.capital) + (now?.lockedMm ?? 0n) + (now?.posPnl ?? 0n), floor = (x.maintenanceMargin * 3n) / 5n;
    const all = h.free + h.locked + gains;
    const byOwn = own - floor < all - after.totalMm;
    const equity = h.broke ? 0n : byOwn ? own : all, maintenance = byOwn ? floor : after.totalMm;
    const liquidatable = h.broke || x.takeoverAllowed;
    const liqPrice = liquidationPrice(p, i.markets, i.slot, l.market);
    const liqDistanceBps = liquidatable ? 0n : liqPrice === null || m.markPrice === 0n ? null : ((liqPrice > m.markPrice ? liqPrice - m.markPrice : m.markPrice - liqPrice) * 10_000n) / m.markPrice;
    const status: LegStatus = liquidatable ? "liquidatable" : liqDistanceBps !== null && liqDistanceBps <= NEAR_LIQUIDATION_BPS ? "near" : "ok";
    return [{ ...base, equity, maintenance, surplus: equity - maintenance, liquidatable, bankrupt: h.broke, liqPrice, liqDistanceBps, status, basis: byOwn ? "position" : "account" }];
  });
  const risk = (x: LegHealth) => (x.liquidatable ? -1n : x.liqDistanceBps ?? 10n ** 9n);
  // at risk while the account figure still reads fine: the hedged-user trap. Either this market alone goes to the liquidation price, or all of them move
  // together by NEAR_LIQUIDATION_BPS against this position (the other side of a hedge gains what this one loses, and the total hides it). A plain leveraged
  // position drags the account down with it; its own row already says so.
  const at = (price: (key: string, m: Market) => bigint) => sdkHealth(p, new Map([...i.markets].map(([key, m]): [string, Market] => {
    const to = m.status === STATUS.ACTIVE ? price(key, m) : m.markPrice;
    return [key, to === m.markPrice ? m : { ...m, ...moveCounters(m, to, false, 0n), markPrice: to, lastOracleSlot: i.slot }];
  })), i.slot);
  const fineAt = (x: LegHealth): boolean => {
    if (x.liqPrice === null) return false;
    const alone = at((key, m) => (key === x.market ? x.liqPrice! : m.markPrice));
    if (alone.equity >= alone.maintenanceMargin) return true;
    const bps = x.side === "long" ? 10_000n - NEAR_LIQUIDATION_BPS : 10_000n + NEAR_LIQUIDATION_BPS, all = at((_, m) => (m.markPrice * bps) / 10_000n);
    return all.equity >= all.maintenanceMargin && (all.broke || all.legs.some((l) => l.takeoverAllowed && l.market.toBase58() === x.market));
  };
  const hidden = account.looksFine ? legs.filter((x) => x.status === "liquidatable" || (x.status === "near" && fineAt(x))).sort((a, b) => (risk(a) < risk(b) ? -1 : 1)) : [];
  return { account, legs, hidden };
}
