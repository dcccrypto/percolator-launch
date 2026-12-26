"use client";

/**
 * What the order box of a market without price servers knows and does (risk-controller route: one wallet prompt per order, with the quoted limit price). Moved out of LeanTrade.tsx line by
 * line; the box only draws what stands here.
 */
import { useMemo } from "react";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { opensPosition, tradeGate, equityForOpening } from "@/lib/engine/addons/views/quote";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";
import { tokenQty, tokensPer, toUnits, NO_UNIT, tokenBoxText } from "@/lib/engine/per-token";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import type { useOrderedMarkets } from "../shared";

export type Markets = ReturnType<typeof useOrderedMarkets>;

export function useCoreOrder({ it, m, buys }: { it: MarketItem; m: Markets; buys: boolean }) {
  const a = useLeanAccount(), seatsOnly = !!useLeanApp().adapter?.seatsOnly;
  const box = useTypedAmount("order", it.address.toBase58()), typed = box.text, inUsd = box.usd;
  // what an opening order here can use: the settled equity less the margin the wallet's positions in other markets already hold (equityForOpening)
  const fullEquity = a.account?.equity ?? 0n;
  const otherIm = it.position ? 0n : (a.account?.totalInitialMargin ?? 0n);
  const equity = equityForOpening(fullEquity, a.account ? a.account.capital + a.account.lockedMargin : null, a.account?.totalInitialMargin ?? 0n, !!it.position);
  const maxFor = (e: bigint) => { try { return it.limitsInput && e > 0n ? maxOrderQty(it.limitsInput, { buys, equity: e }) : null; } catch { return null; } };
  const max = useMemo(() => maxFor(equity), [it.limitsInput, buys, equity]); // eslint-disable-line react-hooks/exhaustive-deps
  const noFree = !it.position && otherIm > 0n && fullEquity > 0n && equity === 0n;
  // the box starts empty: one press must not open a position nobody chose. The quick sizes are one press away
  const size = typed ?? "", per = tokensPer(it);
  const entered = parseUnits(size, 6);
  const q = inUsd ? (entered !== null && it.markPrice > 0n ? (entered * 1_000_000n) / it.markPrice : null) : entered === null ? null : toUnits(entered, per);
  const connected = !!a.wallet;
  const hasAccount = !!a.account;
  const busy = m.busy !== null || a.actions.busy !== null;
  const blocked = tradeBlockReason(it.trading) ?? (marketGroup(it) === "ended" ? "This market has ended (wind-down or resolved): you cannot open here. Positions are closed by the wind-down." : null) ?? (per === null && !it.position ? NO_UNIT : null);
  const gate = tradeGate(it.limitsInput, buys, q, it.walletUnknown, !!it.riskCfg && !!it.position, !!it.halted, openBlockLine(it), it.asset ?? "", per);
  // more than this wallet can open: said before the press, in words only. The button stays on: right after a trade this read can still
  // show no position, and an order that closes it must never be held back. 1 % slack, because `max` moves a little with every price
  const tooBig = !!q && max !== null && max > 0n && !gate.block && q * 100n > max * 101n && opensPosition(it.limitsInput?.taker?.signed ?? 0n, buys, q);
  const notional = q ? (q * it.markPrice) / 1_000_000n : null;
  const asset = it.asset ?? "units";
  const feeBps = it.margins?.tradeFeeBps, spreadBps = it.limits?.spreadBps;
  const canSend = connected && hasAccount && !busy && !box.resting && !blocked && !gate.block && !!it.riskCfg && !!q && q > 0n;
  const m1 = it.markPrice;
  // USD entry is a way to type the size: the order itself is always the asset quantity
  const flip = () => box.convert(q && q > 0n ? (inUsd ? tokenBoxText(q, per) : formatUnits((q * m1) / 1_000_000n, 6, 2)) : "", !inUsd);
  const setQty = (v: bigint) => box.type(inUsd ? formatUnits((v * m1) / 1_000_000n, 6, 2) : tokenBoxText(v, per));
  // leverage = order value / the equity this order can use; the slider sets the size and stops where the market (or the collateral) does
  const maxNotional = max !== null ? (max * m1) / 1_000_000n : 0n;
  const levOf = (n: bigint) => (equity > 0n ? Number((n * 100n) / equity) / 100 : 0);
  const maxLev = Math.floor(levOf(maxNotional) * 10) / 10, lev = notional !== null ? levOf(notional) : 0;
  const setLev = (x: number) => { const v = m1 > 0n ? (equity * BigInt(Math.round(x * 100)) * 10_000n) / m1 : 0n; setQty(max !== null && (v > max || x >= maxLev) ? max : v); };
  const send = () => { if (!canSend) return; void m.trade(it.riskCfg!, buys, q!, gate.quote?.limitPx, box.sending()); };
  const held = it.limitsInput?.taker?.signed ?? 0n;
  return { a, seatsOnly, box, inUsd, equity, max, noFree, size, per, q, connected, hasAccount, busy, blocked, gate, tooBig, notional, asset, feeBps, spreadBps, canSend, flip, setQty, lev, maxLev, setLev, send, held };
}
