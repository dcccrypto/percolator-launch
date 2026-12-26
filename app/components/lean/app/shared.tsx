"use client";

/**
 * Building blocks shared by the Lean pages: market list rows, the trading-account panel (faucet, deposit, withdraw), the positions table and the
 * trade-history table. Every number comes from lib/engine (adapter reads, add-on views) or the indexer; nothing here builds an instruction.
 */
import { perEightHours } from "@/lib/engine/slot-time";
import { useMemo, useState, type FC } from "react";
import Link from "next/link";
import type { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { formatMarkPrice } from "@/lib/format";
import { parseUnits } from "@/lib/engine/units";
import { foreignMarketLabel } from "@/lib/engine/lean";
import { marketGroup, type MarketGroup } from "@/lib/engine/addons/views/market-order";
import { feedUnchecked, listIncomplete, marketName, type MarketItem, sameRead } from "@/lib/engine/addons/views/read";
import { flagWords, shortMint } from "@/lib/feeds/client";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { MarketWarnings, MarketNotes, nameWithNotes } from "../addons/UserTokenNotes";
import { pctOfE6 } from "@/lib/engine/addons/views/funding";
import { stageLine } from "@/lib/engine/addons/views/enable";
import type { EnginePosition } from "@/lib/engine/types";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { ACCOUNT_EQUITY_HINT, ACCOUNT_EQUITY_LABEL, ACCOUNT_MM_HINT, ACCOUNT_MM_LABEL, LIQ_PRICE_HEADER, LIQ_PRICE_HINT, POSITION_HEALTH_HEADER, POSITION_HEALTH_HINT, hiddenRiskText } from "@/lib/engine/leg-health-copy";
import { describeEntryPrice } from "@/lib/entry-price-display";
import { sinceEntry } from "@/lib/engine/entry";
import { sinceRead, useLivePrices, type Live } from "@/hooks/lean/addons/useLivePrice";
import { nowFreeOf } from "@/lib/engine/addons/seat/free";
import { seatBook, seatEntry } from "@/lib/engine/addons/seat/entry";
import { pnlParts, type PnlParts } from "@/lib/engine/addons/seat/pnl";
import { HealthCell, LiqCell, PnlBreakdown, pnlText, pnlTone, signedPct } from "./PositionCells";
import { SplitLine } from "./SplitLine";
import { BusyButton } from "./kit";
import { useEntryPrices } from "@/hooks/lean/useEntryPrices";
import { closeNote, isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { useLeanAccount, useLeanApp, useLeanAppFaucet, useLeanMarkets } from "./LeanAppProvider";
import { offeredInOrder, openInterestNotional } from "@/lib/engine/market-heads";
import { useIndexerEvents, useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useMarketIntent } from "@/hooks/lean/useMarketIntent";
import { LivePx } from "./trade/LiveMark";
import { Change } from "./trade/Change";
import { MarketImg, MarketName, marketFacts } from "./TokenImg";
import { ActionStatus, ConnectPrompt, Notice, Panel, Stat, StatGrid, ago, explorerTx, inputCls, mono, shortKey, tdCls, thCls, usd } from "./ui";
import { tokenPxText, tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";

/* ------------------------------------------------------------------ markets */

export const STATUS_TEXT: Record<MarketGroup, string> = { live: "Trading", pending: "Not trading yet", ended: "Ended" };

export function statusOf(it: MarketItem): { group: MarketGroup; text: string } {
  const group = marketGroup(it);
  if (group === "pending" && it.trading) return { group, text: it.trading.stage === "no-liquidity" ? "No liquidity" : "Setting up" };
  // a market with no live price is "Paused" (the same word as the Markets filter); "Closes only" is for a market the operator halted, or a user token's that opening is paused on
  if (group === "live" && (it.halted || openBlockLine(it))) return { group, text: it.halted && isMarketStale(it) ? "Paused" : "Closes only" };
  return { group, text: STATUS_TEXT[group] };
}

export const StatusBadge: FC<{ it: MarketItem }> = ({ it }) => {
  const s = statusOf(it);
  const color = s.group === "live" ? (it.halted || openBlockLine(it) ? "var(--warning)" : "var(--long)") : s.group === "pending" ? "var(--text-secondary)" : "var(--text-dim)";
  return (
    <span data-testid="market-status" data-group={s.group} className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em]" style={{ color }} title={it.trading ? stageLine(it.trading) : undefined}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{s.text}
    </span>
  );
};

/** funding per 8 h as a signed percent (positive: longs pay shorts); "–" when the market has no live funding */
export function fundingText(it: MarketItem, hours: 1 | 8 = 8): string {
  if (it.funding.kind !== "relay") return "–";
  const r = perEightHours(it.funding.rateE6), a = (r < 0n ? -r : r) / (hours === 1 ? 8n : 1n);
  return `${a === 0n ? "" : r > 0n ? "+" : "-"}${pctOfE6(a, hours === 1 ? 4 : 3)}`;
}

export const maxLevText = (it: MarketItem): string => {
  if (it.limits) return `${(Number(it.limits.maxLevX100) / 100).toFixed(it.limits.maxLevX100 % 100n === 0n ? 0 : 1)}x`;
  if (it.margins && it.margins.imBps > 0n) return `${Math.floor(10_000 / Number(it.margins.imBps))}x`;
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
  return { ...m, isEarly, ordered, nameOf: (it: MarketItem) => marketName(it, m.items), fromLive: (it: MarketItem) => !isEarly || live.has(it.address.toBase58()) };
}

/** a part of the wallet's money could not be read: a market says so itself, or the list is short of markets it may be in. Nothing is then said to be zero or none */
export const walletUnread = (items: readonly MarketItem[] | undefined, wallet: string | null | undefined, only?: string): boolean =>
  !!items && (items.some((x) => x.walletUnknown && (!only || x.address.toBase58() === only)) || (!!wallet && (listIncomplete(items) || feedUnchecked(items, only ?? wallet))));

/** marks the markets of the deployment itself; anybody can launch another one on the same asset */
export const OfficialMark: FC = () => <span data-testid="market-official" title="Run by Percolator. Every other market was launched by a user" className="ml-2 inline-block rounded-sm border border-[var(--accent)]/40 px-1 align-middle text-[9px] font-medium uppercase tracking-[0.1em] text-[var(--accent-text)]">Official</span>;

export const MarketRow: FC<{ it: MarketItem; name: string; compact?: boolean }> = ({ it, name, compact }) => {
  const oi = openInterestNotional(it), { forMarket, volumeOf } = useIndexStats(), intent = useMarketIntent();
  return (
    <Link href={`/trade/${it.address.toBase58()}`} prefetch={false} {...intent(it)} data-testid="lean-market-row" data-market={it.address.toBase58()} data-group={marketGroup(it)}
      className={`grid grid-cols-[minmax(140px,2fr)_1fr_1fr] items-center gap-2 border-t border-[var(--border)] px-4 py-3 transition-colors hover:bg-[var(--accent)]/[0.04] ${compact ? "" : "lg:grid-cols-[minmax(170px,2.2fr)_1fr_0.7fr_0.8fr_0.8fr_0.9fr_0.6fr_1fr]"}`}>
      <div className="flex min-w-0 items-center gap-2.5">
        <MarketImg it={it} size={28} />
        <div className="min-w-0">
        <div className="truncate text-[14px] font-semibold text-[var(--text)]"><MarketName name={name} />{it.official && <OfficialMark />}</div>
        {it.mint || it.flags?.length || it.position ? <div className="truncate text-[11px] text-[var(--text-secondary)]" style={mono}>{[it.mint ? `mint ${shortMint(it.mint)}` : "", it.flags?.length ? flagWords(it.flags).join(", ") : "", it.position ? `you: ${it.position.side}` : ""].filter(Boolean).join(" · ")}</div> : null}
        {marketFacts(it) ? <div data-testid="lean-row-facts" className="truncate text-[11px] text-[var(--text-secondary)]" style={mono}>{marketFacts(it)}</div> : null}
        <MarketWarnings it={it} />
        </div>
      </div>
      <div className="text-right text-[13px] tabular-nums text-[var(--text)]" style={mono}><LivePx it={it} /></div>
      {!compact && <div className="hidden text-right lg:block"><Change pct={forMarket(it)?.change24h} /></div>}
      {!compact && <div data-testid="lean-row-volume" className="hidden text-right text-[13px] tabular-nums text-[var(--text-secondary)] lg:block" style={mono}>{volumeText(volumeOf(it))}</div>}
      {!compact && <div className="hidden text-right text-[13px] tabular-nums text-[var(--text-secondary)] lg:block" style={mono} title="Funding per 8 hours; positive = longs pay shorts">{fundingText(it)}</div>}
      {!compact && <div className="hidden text-right text-[13px] tabular-nums text-[var(--text-secondary)] lg:block" style={mono}>{oi === null ? "–" : usd(oi, 0)}</div>}
      {!compact && <div className="hidden text-right text-[13px] tabular-nums text-[var(--text-secondary)] lg:block" style={mono}>{maxLevText(it)}</div>}
      <div className="text-right">
        {/* where there is no 24 h column of its own (phone, home page) a market that trades normally shows its day instead of the word "Trading" */}
        {marketGroup(it) === "live" && !it.halted && !openBlockLine(it)
          ? <><span data-testid="lean-row-day" className={compact ? "" : "lg:hidden"}><Change pct={forMarket(it)?.change24h} /><span className="block text-[11px] tabular-nums text-[var(--text-dim)]" style={mono}>{volumeText(volumeOf(it))}</span></span>{!compact && <span className="max-lg:hidden"><StatusBadge it={it} /></span>}</>
          : <StatusBadge it={it} />}
      </div>
    </Link>
  );
};

export const MarketHeaderRow: FC<{ compact?: boolean }> = ({ compact }) => (
  <div className={`grid grid-cols-[minmax(140px,2fr)_1fr_1fr] gap-2 px-4 py-2 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-dim)] ${compact ? "" : "lg:grid-cols-[minmax(170px,2.2fr)_1fr_0.7fr_0.8fr_0.8fr_0.9fr_0.6fr_1fr]"}`}>
    <div>Market</div><div className="text-right">Mark</div>
    {!compact && <div className="hidden text-right lg:block">24h</div>}
    {!compact && <div className="hidden text-right lg:block">Volume 24h</div>}
    {!compact && <div className="hidden text-right lg:block">Funding 8h</div>}
    {!compact && <div className="hidden text-right lg:block">Open interest</div>}
    {!compact && <div className="hidden text-right lg:block">Max lev</div>}
    <div className="text-right">{compact ? "24h / volume" : "Status"}</div>
  </div>
);

/* ------------------------------------------------------------------ account */

/** wallet balance, collateral, equity; faucet; deposit and withdraw. `compact` = the trade page's side panel */
/** 1,250 USDC = half the test grant (LEAN_FAUCET_USDC_UNITS 2500) */
const FAUCET_OFFER_BELOW = 1_250_000_000n;
export const AccountPanel: FC<{ compact?: boolean }> = ({ compact }) => {
  const a = useLeanAccount();
  const marketsBusy = useLeanMarkets().busy !== null;
  const faucet = useLeanAppFaucet();
  const depBox = useTypedAmount("deposit"), wdBox = useTypedAmount("withdraw", "", true), dep = depBox.text ?? "", wd = wdBox.text ?? "";
  if (useLeanApp().adapter?.seatsOnly) return null; // no account of the wallet's own: each market holds its money (SeatMoney, SeatsPanel)
  if (!a.wallet) return <Panel title="Trading account" testid="lean-account"><ConnectPrompt what="deposit and trade" /></Panel>;
  const deposit = parseUnits(dep, a.quoteDecimals), withdraw = parseUnits(wd, a.quoteDecimals);
  const short = deposit !== null && a.tokenBalance != null && deposit > a.tokenBalance;
  // one wallet action at a time across panels: a trade pending in the ticket also holds deposit / withdraw
  const busy = a.actions.busy !== null || marketsBusy;
  const acct = a.account;
  const free = acct ? acct.capital : null;
  // equity counts too: a gain of a closed position is settled first and can then be taken out
  const most = !acct ? 0n : acct.equity > acct.capital ? acct.equity : acct.capital, over = withdraw !== null && !!acct && withdraw > most;
  // what can leave now, by the last read: open positions keep their initial margin, and a gain that is not booked yet does not leave. The button stays on: the read may be late
  const nowFree = nowFreeOf(acct), tooMuch = withdraw !== null && !!acct && withdraw > nowFree;
  return (
    <Panel title="Trading account" testid="lean-account">
      <StatGrid cols={compact ? 2 : 4}>
        <Stat label="Wallet USDC" testid="lean-wallet-balance" value={a.tokenBalance == null ? "…" : usd(a.tokenBalance)} />
        <Stat label="Collateral" testid="lean-capital" value={acct === undefined ? "…" : acct ? usd(acct.capital) : "no account yet"} hint="Free collateral in your trading account" />
        <Stat label={ACCOUNT_EQUITY_LABEL} testid="lean-equity" value={acct ? usd(acct.equity) : "–"} hint={ACCOUNT_EQUITY_HINT} />
        <Stat label={ACCOUNT_MM_LABEL} testid="lean-mm" value={acct ? usd(acct.totalMaintenanceMargin) : "–"} hint={ACCOUNT_MM_HINT} />
      </StatGrid>
      {/* the faucet refuses a wallet that already holds half a grant: no button for it then */}
      {faucet.enabled && (!!faucet.msg || a.tokenBalance == null || a.tokenBalance < FAUCET_OFFER_BELOW) && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-sm border border-dashed border-[var(--border)] px-3 py-2">
          <span className="text-[12px] text-[var(--text-secondary)]">Devnet test funds:</span>
          <BusyButton size="sm" variant="glow" data-testid="lean-faucet" busy={faucet.busy} disabled={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</BusyButton>
          {faucet.msg && <span data-testid="lean-faucet-msg" className="text-[12px] text-[var(--text-secondary)]">{faucet.msg}</span>}
        </div>
      )}
      <div className={`mt-4 grid gap-3 ${compact ? "" : "md:grid-cols-2"}`}>
        <div className="flex gap-2">
          <input data-testid="lean-deposit-input" className={inputCls} inputMode="decimal" aria-label="Deposit (USDC)" placeholder="USDC" value={dep} readOnly={depBox.locked} onChange={(e) => depBox.type(e.target.value)} />
          <BusyButton size="md" variant="primary" data-testid="lean-deposit-submit" disabled={depBox.resting || busy || acct === undefined || !deposit || deposit <= 0n || short} busy={a.actions.busy === "deposit"}
            onClick={() => deposit && void a.actions.deposit(deposit, depBox.sending())}>Deposit</BusyButton>
        </div>
        <div className="flex gap-2">
          <input data-testid="lean-withdraw-input" className={inputCls} inputMode="decimal" aria-label="Withdraw (USDC)" title="Any amount that leaves your account above initial margin. Leave empty to withdraw everything free." placeholder={free != null && free > 0n ? `max ${usd(free)}` : "USDC"} value={wd} readOnly={wdBox.locked} onChange={(e) => wdBox.type(e.target.value)} />
          <BusyButton size="md" variant="secondary" data-testid="lean-withdraw-submit" disabled={busy || wdBox.resting || !acct || over || (wd.trim() === "" ? acct.capital <= 0n && acct.equity <= 0n : !withdraw)} busy={a.actions.busy === "withdraw"}
            onClick={() => void a.actions.withdraw(wd.trim() ? (withdraw ?? undefined) : undefined, wdBox.sending())}>{wd.trim() ? "Withdraw" : "Withdraw all"}</BusyButton>
        </div>
      </div>
      {(over || tooMuch) && <p data-testid="lean-withdraw-over" role="status" className="mt-2 text-[12px] text-[var(--warning)]">{acct && acct.positions.length > 0 ? `About ${usd(nowFree)} can leave now. Your open positions keep the rest.` : `You can withdraw up to ${usd(nowFree)}.`}</p>}
      {short && <p data-testid="lean-deposit-short" role="status" className="mt-2 text-[12px] text-[var(--warning)]">You only have {usd(a.tokenBalance ?? 0n)} in your wallet.</p>}
      <BoxNote boxes={[depBox, wdBox]} busy={busy} testid="lean-withdraw-wait" />
      <div className="mt-3"><ActionStatus status={a.actions.status} error={a.actions.error} testid="lean-status" /></div>
    </Panel>
  );
};

/* ------------------------------------------------------------------ positions */

export interface PositionRow { key: string; item: MarketItem | null; name: string; side: "long" | "short"; size: bigint | null; notional: bigint; pnl: bigint | null; mm: bigint | null; core: EnginePosition | null; health: LegHealth | null; /** average fill price, when the fills add up to the position */ entry: bigint | null; /** what it is valued at on the page: the live price, or the mark without one. To look at, never an order's input */ live: Live | null; /** profit since entry at that price */ since: { pnl: bigint; bps: bigint } | null; /** a seat's result in its parts: `since` is their net */ parts?: PnlParts | null; /** a seat's leverage, in tenths */ leverX10?: number }

/** the wallet's open positions: each market item that has one (with PnL from the trading account's leg when it is found) */
export function usePositions(): { rows: PositionRow[] | undefined; markets: ReturnType<typeof useOrderedMarkets>; account: ReturnType<typeof useLeanAccount> } {
  const markets = useOrderedMarkets();
  const account = useLeanAccount();
  const entryPrice = useEntryPrices(useLeanApp().connection, account.wallet?.toBase58() ?? null, account.account);
  const liveOf = useLivePrices(useMemo(() => (markets.items ?? []).filter((it) => !!it.position), [markets.items]));
  const rows = useMemo(() => {
    if (!markets.items || account.account === undefined) return undefined;
    const legs = account.account?.positions ?? [];
    const used = new Set<EnginePosition>();
    const out: PositionRow[] = [];
    const entryOf = (l: EnginePosition | null, live: Live | null, it?: MarketItem): Pick<PositionRow, "entry" | "since" | "parts" | "live"> => {
      const held = !l ? 0n : l.side === "long" ? l.size : -l.size, entry = it?.seat ? seatEntry(it.seat) : l?.marketAddress ? entryPrice(l.marketAddress) : null;
      // a list read carries the market apart from the seat; without the market's fee there are no parts to show
      const book = l && it?.seat && it.margins ? seatBook(it.seat) : null, parts = book && live ? pnlParts(book, it!.seat!.core?.market ?? it!.coreState, it!.markPrice, it!.margins!.tradeFeeBps, live.state === "live" ? live.px : null) : null;
      if (parts) return { entry, live, parts, since: { pnl: parts.net, bps: parts.paid > 0n ? (parts.net * 10_000n) / parts.paid : 0n } };
      return { entry, live, since: entry !== null && live !== null ? sinceEntry(held, entry, live.px) : null };
    };
    for (const it of markets.items) {
      if (!it.position) continue;
      const leg = it.bySeat ? it.seat?.account.positions[0] ?? null : legs.find((l) => l.marketId === foreignMarketLabel(it.address) || l.marketId === it.label) ?? null;
      if (leg) used.add(leg);
      const live = liveOf(it), gain = sinceRead(leg, live), money = it.bySeat && it.seat ? it.seat.account.equity + gain : undefined, worth = leg ? leg.notional + (leg.side === "long" ? gain : -gain) : it.position.notional;
      out.push({ ...(money !== undefined && money > 0n ? { leverX10: Number((worth * 10n + money / 2n) / money) } : {}), key: it.address.toBase58(), item: it, name: markets.nameOf(it), side: it.position.side, size: leg?.size ?? null, notional: worth, pnl: leg?.pnl ?? null, mm: leg?.maintenanceMargin ?? null, core: leg, health: leg?.health ?? null, ...entryOf(leg, live, it) });
    }
    // the account shows a position the market list does not (its read of this wallet failed or is older): the market is still known, so it can be closed there
    for (const l of legs) if (!used.has(l)) {
      const item = markets.items.find((x) => x.address.toBase58() === l.marketAddress) ?? null;
      out.push({ key: item ? l.marketAddress! : l.marketId, item, name: item ? markets.nameOf(item) : l.symbol, side: l.side, size: l.size, notional: l.notional, pnl: l.pnl, mm: l.maintenanceMargin, core: l, health: l.health ?? null, ...entryOf(l, item ? liveOf(item) : null) });
    }
    return out;
  }, [markets.items, account.account, markets, entryPrice, liveOf]);
  return { rows, markets, account };
}

const ENTRY_HINT = "Average price of your fills, from the trade history. A dash while a fill may be missing there.";
const PNL_HINT = "At the price in the Price column against your entry. Fees and funding are not included.";
const PRICE_HINT = "The live price, and under it the price on chain: liquidations are decided on that one.";
const PNL_HEAD = "Of the open position. Tap a figure for its parts; the words under it say what it includes.";
const UNSETTLED_HINT = "Not yet moved into your collateral. Your entry price is not known yet, so this is not the whole result.";
export { pnlText, pnlTone };


/** the positions that are at risk while the account figure looks fine, in plain words (one line each) */
export const HiddenRiskNotice: FC<{ rows: PositionRow[]; account: ReturnType<typeof useLeanAccount>["account"] }> = ({ rows, account }) => {
  const hidden = account?.health?.hidden ?? [];
  if (!account?.health || hidden.length === 0) return null;
  const nameOf = (h: LegHealth) => rows.find((r) => r.health === h || r.core?.marketAddress === h.market)?.name ?? shortKey(h.market);
  const perOf = (h: LegHealth) => tokensPer(rows.find((r) => r.health === h || r.core?.marketAddress === h.market)?.item);
  const worst = hidden.some((h) => h.liquidatable);
  return (
    <div data-testid="lean-hidden-risk" data-level={worst ? "now" : "near"} className="px-4 pb-3">
      <Notice tone={worst ? "error" : "warn"}>
        <strong>{worst ? "A position can be liquidated even though your account looks fine." : "One position is closer to liquidation than your account total shows."}</strong>
        <ul className="mt-1 list-disc space-y-1 pl-5">{hidden.map((h) => <li key={h.legIndex} data-testid="lean-hidden-risk-line">{hiddenRiskText(h, nameOf(h), perOf(h))}</li>)}</ul>
      </Notice>
    </div>
  );
};

/** profit since entry; while the entry is not known, what the chain has not settled yet, and called that */
const PnlCell: FC<{ r: PositionRow }> = ({ r }) => {
  // entry against price, said here and not behind a press
  if (r.parts) return <><PnlBreakdown p={r.parts} /><SplitLine p={r.parts} testid="lean-position-split" className="mt-1 flex-col items-end @max-3xl:items-start" /></>;
  const v = r.since?.pnl ?? r.pnl;
  return <div style={{ ...mono, color: v === null ? undefined : pnlTone(v) }}>{v === null ? "–" : pnlText(v)}{v !== null && <div className={`text-[11px] ${r.since ? "" : "text-[var(--text-dim)]"}`}>{r.since ? signedPct(r.since.bps) : "unsettled"}</div>}</div>;
};

/** in a narrow place (under 768 px of its own width) each position row becomes a small card: label above value, health and liquidation price on their own lines (the table needs 760 px) */
const mobCell = "@max-3xl:block @max-3xl:p-0! @max-3xl:text-left! @max-3xl:before:mb-0.5 @max-3xl:before:block @max-3xl:before:text-[10px] @max-3xl:before:uppercase @max-3xl:before:tracking-wide @max-3xl:before:text-[var(--text-dim)] @max-3xl:before:content-[attr(data-label)]";
export const PositionsTable: FC<{ only?: string; /** the ticket beside it says what happened */ quiet?: boolean; /** closes the position in this market of signed orders, here on its own page */ closer?: { key: string; off: boolean; busy: boolean; run: () => void }; testid?: string; /** what an empty table says where it is not the whole answer */ none?: string; /** the market whose page this is: its ticket is right here */ here?: string; /** how the page names a market that is off the list */ named?: (it: MarketItem) => { name: string; item: MarketItem } }> = ({ only, quiet, closer, testid = "lean-positions", none, here, named }) => {
  const { rows, markets, account } = usePositions();
  const shown = rows?.filter((r) => !only || r.key === only);
  // a read that failed is not "you have nothing"
  const unread = walletUnread(markets.items, account.wallet?.toBase58(), only);
  const unreadLine = <p data-testid="lean-positions-unread" className="px-4 pb-4 text-[13px] text-[var(--warning)]">{shown?.length ? "Some of your positions could not be read just now." : "Your positions could not be read just now."} It retries on its own.</p>;
  const busy = markets.busy !== null || account.actions.busy !== null;
  if (!account.wallet) return <Panel title="Positions" testid={testid}><p className="text-[13px] text-[var(--text-secondary)]">Connect a wallet to see your positions.</p></Panel>;
  return (
    <Panel title="Positions" testid={testid} pad={false}>
      {!shown ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">Loading…</p> : shown.length === 0 && unread ? unreadLine : shown.length === 0 ? <p data-testid="lean-no-positions" className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{none ?? "No open positions."}</p> : (
        <>
        <HiddenRiskNotice rows={shown} account={account.account} />
        {unread && unreadLine}
        {/* by its own width, not the screen's: beside the ticket it is narrow on a wide screen too. relative: the hidden column name would else widen the page */}
        <div className="@container relative overflow-x-auto">
          <table role="table" className="w-full @3xl:min-w-[760px] @max-3xl:block">
            <thead className="@max-3xl:hidden"><tr><th className={thCls}>Market</th><th className={`${thCls} text-right`}>Size</th><th className={`${thCls} text-right`} title={ENTRY_HINT}>Entry</th><th className={`${thCls} text-right`} title={PRICE_HINT}>Price</th><th className={`${thCls} text-right`} title={PNL_HEAD}>PnL</th><th className={`${thCls} text-right`} title={LIQ_PRICE_HINT}>{LIQ_PRICE_HEADER}</th><th className={thCls} title={POSITION_HEALTH_HINT}>{POSITION_HEALTH_HEADER}</th><th className={thCls}><span className="sr-only">Close</span></th></tr></thead>
            <tbody role="rowgroup" className="@max-3xl:block">
              {shown.map((row) => {
                const r = named && row.item ? { ...row, ...named(row.item) } : row;
                const h = r.health, per = tokensPer(r.item), on = r.live?.state === "live";
                const entryDisplay = describeEntryPrice({ entryE6: r.entry, source: r.entry === null ? "unknown" : "server", formatPrice: (v: bigint) => tokenPxText(v, per), unknownText: "–" });
                return (
                <tr key={r.key} role="row" data-testid="lean-position-row" data-market={r.key} data-side={r.side} data-health={h?.status ?? "none"} className="border-t border-[var(--border)] @max-3xl:grid @max-3xl:grid-cols-3 @max-3xl:gap-x-3 @max-3xl:gap-y-2 @max-3xl:px-4 @max-3xl:py-3">
                  <td role="cell" data-label="Market" className={`${tdCls} ${mobCell}`}>
                    <span className="inline-flex items-center gap-1.5 align-middle"><MarketImg it={r.item ?? { label: r.name }} size={18} />{r.item ? <Link className="hover:text-[var(--accent-text)]" href={`/trade/${r.key}`}><MarketName name={r.name} /></Link> : r.name}</span>
                    <div className="text-[11px]" style={{ color: r.side === "long" ? "var(--long)" : "var(--short)" }}>{r.side}</div>
                    {r.item ? <MarketNotes it={r.item} /> : null}
                  </td>
                  <td role="cell" data-label="Size" className={`${tdCls} text-right ${mobCell}`} style={mono}>{r.size === null ? "–" : tokenQtyText(r.size, per)}<div className="whitespace-nowrap text-[11px] text-[var(--text-dim)]">{usd(r.notional)}{r.leverX10 !== undefined && <span data-testid="lean-position-lever" title="The position's value over your money behind it in this market"> · {(r.leverX10 / 10).toFixed(1)}x</span>}</div></td>
                  <td role="cell" data-label="Entry" className={`${tdCls} text-right ${mobCell}`} style={mono} data-testid="lean-position-entry" title={ENTRY_HINT}>{entryDisplay.text}{entryDisplay.known && <div className="whitespace-nowrap text-[11px] text-[var(--text-dim)]">{r.parts && r.parts.entryCost !== null ? "spread is in it" : "from trades"}</div>}</td>
                  <td role="cell" data-label="Price" className={`${tdCls} text-right ${mobCell}`} style={mono} title={PRICE_HINT}><div data-testid="lean-position-mark" data-live={r.live?.state}>{r.item ? tokenPxText(r.live?.px ?? r.item.markPrice, per) : "–"}</div>{r.item && on ? <div data-testid="lean-position-chain" className="whitespace-nowrap text-[11px] text-[var(--text-dim)]">{tokenPxText(r.item.markPrice, per)} on chain</div> : r.live?.state === "stopped" ? <div data-testid="lean-position-stopped" className="text-[11px] text-[var(--warning)]">live price stopped, on chain</div> : null}</td>
                  <td role="cell" data-label="PnL" className={`${tdCls} text-right ${mobCell} @max-3xl:has-[[open]]:col-span-3`} title={r.parts ? undefined : r.since ? PNL_HINT : UNSETTLED_HINT} data-testid="lean-position-pnl"><PnlCell r={r} /></td>
                  <td role="cell" data-label={LIQ_PRICE_HEADER} className={`${tdCls} text-right ${mobCell}`} data-testid="lean-position-liq" title={LIQ_PRICE_HINT}>
                    {h ? <LiqCell h={h} per={per} live={on ? r.live!.px : null} /> : "–"}
                  </td>
                  <td role="cell" data-label={POSITION_HEALTH_HEADER} className={`${tdCls} ${mobCell} @max-3xl:col-span-2`} data-testid="lean-position-health">
                    {h ? <HealthCell h={h} /> : r.mm === null ? "–" : <span className="text-[11px] text-[var(--text-dim)]">needs {usd(r.mm)}</span>}
                  </td>
                  <td role="cell" className={`${tdCls} text-right ${mobCell} @max-3xl:col-span-1 @max-3xl:self-end @max-3xl:before:hidden`}>
                    {closer?.key === r.key ? (
                      <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" disabled={closer.off} busy={closer.busy} onClick={closer.run}>Close</BusyButton>
                    ) : r.item?.bySeat ? (
                      <Link data-testid="lean-position-manage" className="text-[12px] underline hover:text-[var(--accent)]" href={`/trade/${r.key}`} onClick={(e) => { const t = here === r.key ? document.getElementById("order") : null; if (t) { e.preventDefault(); t.scrollIntoView({ behavior: "smooth", block: "start" }); } }}>Close or change</Link>
                    ) : r.item?.riskCfg ? (
                      <BusyButton size="sm" variant="secondary" data-testid="lean-position-close" disabled={busy} busy={markets.busy === "close position"} onClick={() => void markets.closePosition(r.item!.riskCfg!)}>Close</BusyButton>
                    ) : r.core && !r.core.foreign && !r.core.noMatcher ? (
                      <Button size="sm" variant="secondary" data-testid="lean-position-close" disabled={busy} onClick={() => void account.actions.close(r.core!.marketId, r.core!.side === "long" ? r.core!.size : -r.core!.size)}>Close</Button>
                    ) : <span className="text-[11px] text-[var(--text-dim)]">no close here</span>}
                    {r.item?.riskCfg && !r.item.bySeat && closeNote(r.item) && <div data-testid="lean-close-old-price" className="mt-1 text-[11px] text-[var(--warning)]">{closeNote(r.item)}</div>}
                  </td>
                </tr>
              );})}
            </tbody>
          </table>
        </div>
        </>
      )}
      {!quiet && <div className="px-4 pb-3"><ActionStatus status={markets.status} tx={markets.statusTx} error={markets.actionError} testid="lean-trade-status" /></div>}
    </Panel>
  );
};

/* ------------------------------------------------------------------ history */

export interface LiquidationRow { signature: string; market: string | null; at?: string; portfolios: string[] }

/** liquidations from the indexer's events (the indexer stores a Core Liquidate it cannot fully resolve as `unresolved_fill` with the victim portfolios) */
/** indexer event kinds a liquidation shows up as: a Core fill the indexer could not pair (detail.op "Liquidate"), and a future dedicated kind */
export const LIQUIDATION_EVENT_KINDS = ["unresolved_fill", "liquidation"] as const;

export function useLiquidations(f: { market?: string | null; portfolio?: string | null; limit?: number }): { rows: LiquidationRow[] | undefined; error: string | null } {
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
      const ps = Array.isArray((e.detail as { portfolios?: unknown }).portfolios) ? ((e.detail as { portfolios: unknown[] }).portfolios.filter((x) => typeof x === "string") as string[]) : [];
      if (f.portfolio && !ps.includes(f.portfolio) && e.subject !== f.portfolio) continue;
      out.push({ signature: e.signature, market: e.slab_address, at: (e as { block_time?: string }).block_time ?? e.created_at, portfolios: ps });
    }
    for (const t of trades.rows ?? []) if (t.is_liquidation && t.tx_signature && !out.some((o) => o.signature === t.tx_signature)) out.push({ signature: t.tx_signature, market: t.slab_address, at: t.created_at, portfolios: [] });
    return out;
  }, [fills.rows, liqs.rows, trades.rows, f.portfolio]); // eslint-disable-line react-hooks/exhaustive-deps
  return { rows, error: ev.error };
}

export const HistoryTable: FC<{ trader?: string | null; market?: string | null; title?: string; testid?: string; limit?: number; names?: (address: string) => string }> = ({ trader, market, title = "Trade history", testid = "lean-history", limit = 50, names }) => {
  const h = useIndexerTrades({ trader, market, limit });
  // a row names its market by address: its unit says how many tokens its size and price count. Not known yet = no number rather than a number in the wrong unit
  const items = useLeanMarkets().items, tokenMarkets = !!useLeanApp().addons.caps?.tokenMarkets;
  const perOf = (address: string): bigint | null => { const it = items?.find((x) => x.address.toBase58() === address); return it ? tokensPer(it) : items && !tokenMarkets ? 1n : null; };
  if (!h.enabled) return null;
  const rows: IndexerTrade[] | undefined = h.rows;
  return (
    <Panel title={title} testid={testid} pad={false}>
      {h.error && !rows ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{h.error}</p> : !rows ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">Loading…</p> : rows.length === 0 ? (
        <p data-testid={`${testid}-empty`} className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">No trades yet. A trade appears here about a minute after it lands.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px]">
            <thead><tr><th className={thCls}>Time</th>{!market && <th className={thCls}>Market</th>}{!trader && <th className={thCls}>Trader</th>}<th className={thCls}>Side</th><th className={`${thCls} text-right`}>Size</th><th className={`${thCls} text-right`}>Price</th><th className={`${thCls} text-right`}>Tx</th></tr></thead>
            <tbody>
              {rows.map((t, i) => (
                <tr key={`${t.tx_signature ?? i}-${t.leg_index}-${i}`} data-testid={`${testid}-row`} data-kind={t.kind} data-liq={t.is_liquidation ? "1" : "0"} className="border-t border-[var(--border)]">
                  <td className={`${tdCls} text-[var(--text-secondary)]`} title={t.created_at}>{ago(t.created_at)}</td>
                  {!market && <td className={tdCls}><Link className="hover:text-[var(--accent-text)]" href={`/trade/${t.slab_address}`}>{names?.(t.slab_address) ?? shortKey(t.slab_address)}</Link></td>}
                  {!trader && <td className={tdCls} style={mono}>{t.trader ? <Link className="hover:text-[var(--accent-text)]" href={`/trader/${t.trader}`}>{shortKey(t.trader)}</Link> : "–"}</td>}
                  <td className={tdCls} style={{ color: t.side === "long" ? "var(--long)" : t.side === "short" ? "var(--short)" : undefined }}>
                    {t.kind === "wind_down_close" ? "closed by wind-down" : t.is_liquidation ? `liquidated (${t.side ?? "?"})` : t.side ?? "–"}
                  </td>
                  <td className={`${tdCls} text-right`} style={mono}>{t.size === null || perOf(t.slab_address) === null ? "–" : tokenQtyText(BigInt(t.size), perOf(t.slab_address)!)}</td>
                  <td className={`${tdCls} text-right`} style={mono}>{t.price === null || perOf(t.slab_address) === null ? "–" : formatMarkPrice(t.price / Number(perOf(t.slab_address)!))}</td>
                  <td className={`${tdCls} text-right`}>{t.tx_signature ? <a className="text-[var(--text-secondary)] hover:text-[var(--accent-text)]" href={explorerTx(t.tx_signature)} target="_blank" rel="noreferrer">{t.tx_signature.slice(0, 6)}…</a> : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
};

export const LiquidationsTable: FC<{ market?: string | null; portfolio?: string | null; testid?: string; names?: (address: string) => string; title?: string }> = ({ market, portfolio, testid = "lean-liquidations", names, title = "Liquidations" }) => {
  const l = useLiquidations({ market, portfolio });
  return (
    <Panel title={title} testid={testid} pad={false}>
      {!l.rows ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{l.error ?? "Loading…"}</p> : l.rows.length === 0 ? <p data-testid={`${testid}-empty`} className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">No liquidations recorded.</p> : (
        <table className="w-full">
          <thead><tr><th className={thCls}>Time</th>{!market && <th className={thCls}>Market</th>}<th className={thCls}>Account</th><th className={`${thCls} text-right`}>Tx</th></tr></thead>
          <tbody>
            {l.rows.map((r) => (
              <tr key={r.signature} data-testid={`${testid}-row`} className="border-t border-[var(--border)]">
                <td className={`${tdCls} text-[var(--text-secondary)]`}>{ago(r.at)}</td>
                {!market && <td className={tdCls}>{r.market ? <Link className="hover:text-[var(--accent-text)]" href={`/trade/${r.market}`}>{names?.(r.market) ?? shortKey(r.market)}</Link> : "–"}</td>}
                <td className={tdCls} style={mono}>{r.portfolios[0] ? shortKey(r.portfolios[0]) : "–"}</td>
                <td className={`${tdCls} text-right`}><a className="text-[var(--text-secondary)] hover:text-[var(--accent-text)]" href={explorerTx(r.signature)} target="_blank" rel="noreferrer">{r.signature.slice(0, 6)}…</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
};

/** a name lookup for market addresses (indexer rows name markets by address) */
export function useMarketNames(): (address: string) => string {
  const m = useOrderedMarkets();
  return useMemo(() => {
    const map = new Map((m.items ?? []).map((it) => [it.address.toBase58(), nameWithNotes(m.nameOf(it), it)] as const));
    return (a: string) => map.get(a) ?? shortKey(a);
  }, [m]);
}

export const isCreator = (it: MarketItem, w: PublicKey | null): boolean => !!w && !!it.creator && it.creator.equals(w);
/** the wallet can withdraw from this market's liquidity accounts (it is the selected cfg's liquidity authority) */
export const isLpAuth = (it: MarketItem, w: PublicKey | null): boolean => { const a = it.lpAuth ?? it.trading?.lpAuth ?? null; return !!w && !!a && a.equals(w); };
