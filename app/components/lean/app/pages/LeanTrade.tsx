"use client";

/**
 * /trade and /trade/<market> on the Lean engine: market header, order ticket (risk-controller route: one wallet prompt per order, with the
 * quoted limit price), trading account, positions, market info (funding, leverage, room), the market's trades and liquidations.
 */
import { useEffect, useMemo, useRef, useState, type FC } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { tradeGate, defaultOrderSize, fitDefaultToWallet, equityForOpening } from "@/lib/engine/addons/views/quote";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, maxOrderQty, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { feedUnchecked, listIncomplete, listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { flagWords, unitText } from "@/lib/feeds/client";
import { MintChip } from "../../addons/TokenPicker";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { checkHedge } from "@/lib/engine/leg-health";
import { hedgeWarningText } from "@/lib/engine/leg-health-copy";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { isMarketStale, staleLine, slotsAge } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { AccountPanel, HistoryTable, LiquidationsTable, PositionsTable, StatusBadge, isCreator, fundingText, maxLevText, useMarketNames, useOrderedMarkets } from "../shared";
import { ActionStatus, DeploymentGate, Empty, Notice, PageShell, Panel, Stat, StatGrid, inputCls, mono, price, qty, shortKey, usd } from "../ui";

type Markets = ReturnType<typeof useOrderedMarkets>;

/** a market that is not in the list yet (launched a moment ago) is looked for this often and this many times, then with the list's own slow poll */
export const LOOK_EVERY_MS = 3_000;
export const LOOK_TRIES = 10;
/** true while a market named in the address is missing from the list and still being looked for */
function useLookFor(address: string | null, refresh: () => Promise<void>): boolean {
  const read = useRef(refresh);
  read.current = refresh;
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => {
    if (!address) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const next = () => { timer = setTimeout(() => void look(), LOOK_EVERY_MS); };
    const look = async () => {
      if (document.visibilityState !== "hidden") { tries++; await read.current().catch(() => {}); }
      if (!alive) return;
      if (tries >= LOOK_TRIES) setGiven(address); else next();
    };
    next();
    return () => { alive = false; clearTimeout(timer); };
  }, [address]);
  return !!address && given !== address;
}

const Ticket: FC<{ it: MarketItem; m: Markets }> = ({ it, m }) => {
  const a = useLeanAccount();
  const [buys, setBuys] = useState(true);
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [it.address]);
  // what an opening order here can use: the settled equity less the margin the wallet's positions in other markets already hold (equityForOpening)
  const fullEquity = a.account?.equity ?? 0n;
  const otherIm = it.position ? 0n : (a.account?.totalInitialMargin ?? 0n);
  const equity = equityForOpening(fullEquity, a.account ? a.account.capital + a.account.lockedMargin : null, a.account?.totalInitialMargin ?? 0n, !!it.position);
  const maxFor = (e: bigint) => { try { return it.limitsInput && e > 0n ? maxOrderQty(it.limitsInput, { buys, equity: e }) : null; } catch { return null; } };
  const max = useMemo(() => maxFor(equity), [it.limitsInput, buys, equity]); // eslint-disable-line react-hooks/exhaustive-deps
  // the start size is the market default, or about half of what the collateral is predicted to open when the default is more (fitDefaultToWallet), and NEVER larger than
  // what the full equity gave before the margin held in other markets was taken off: the smaller of the two. A start value only: a typed size is never changed and nothing here disables a button.
  const noFree = !it.position && otherIm > 0n && fullEquity > 0n && equity === 0n;
  const baseMax = useMemo(() => maxFor(fullEquity), [it.limitsInput, buys, fullEquity]); // eslint-disable-line react-hooks/exhaustive-deps
  const startSize = useMemo(() => {
    const def = defaultOrderSize(it.limitsInput);
    const old = fitDefaultToWallet(def, baseMax);
    const fitted = fitDefaultToWallet(def, max);
    const o = parseUnits(old, 6), f = parseUnits(fitted, 6);
    return o !== null && f !== null && f > o ? old : fitted;
  }, [it.limitsInput, baseMax, max]);
  const size = typed ?? startSize;
  const q = parseUnits(size, 6);
  const connected = !!a.wallet;
  const hasAccount = !!a.account;
  const busy = m.busy !== null || a.actions.busy !== null;
  const blocked = tradeBlockReason(it.trading) ?? (marketGroup(it) === "ended" ? "This market has ended (wind-down or resolved): you cannot open here. Positions are closed by the wind-down." : null);
  const gate = tradeGate(it.limitsInput, buys, q, it.walletUnknown, !!it.riskCfg && !!it.position, !!it.halted, openBlockLine(it));
  const notional = q ? (q * it.markPrice) / 1_000_000n : null;
  const asset = it.asset ?? "units";
  const feeBps = it.margins?.tradeFeeBps, spreadBps = it.limits?.spreadBps;
  const canSend = connected && hasAccount && !busy && !blocked && !gate.block && !!it.riskCfg && !!q && q > 0n;
  // does this order protect the position(s) it looks like a hedge for? Projected on the account's own state with the program's rule (lib/engine/leg-health.ts)
  const hedge = useMemo(() => {
    const st = a.account?.healthState;
    if (!st || !it.coreState || !q || q <= 0n || feeBps === undefined) return null;
    try { return checkHedge(st, { market: it.address.toBase58(), side: buys ? "long" : "short", qty: q, execPrice: gate.quote?.px, tradeFeeBps: feeBps }, it.coreState); } catch { return null; }
  }, [a.account?.healthState, it.coreState, it.address, q, buys, feeBps, gate.quote?.px]);
  const hedgeText = hedge ? hedgeWarningText(hedge, (k) => m.items?.find((x) => x.address.toBase58() === k) ? m.nameOf(m.items.find((x) => x.address.toBase58() === k)!) : `${k.slice(0, 4)}…${k.slice(-4)}`, m.nameOf(it)) : null;
  const send = () => { if (!canSend) return; void (gate.quote ? m.trade(it.riskCfg!, buys, q!, gate.quote.limitPx) : m.trade(it.riskCfg!, buys, q!)).then(() => setTyped(null)); };
  return (
    <Panel title="Order" testid="lean-ticket">
      <div className="grid grid-cols-2 gap-1 rounded-sm border border-[var(--border)] p-1" role="group" aria-label="Side">
        <button data-testid="lean-side-long" aria-pressed={buys} onClick={() => setBuys(true)} className="rounded-sm py-2 text-[12px] font-semibold uppercase tracking-[0.1em]"
          style={buys ? { background: "color-mix(in srgb, var(--long) 15%, transparent)", color: "var(--long)" } : { color: "var(--text-secondary)" }}>Long</button>
        <button data-testid="lean-side-short" aria-pressed={!buys} onClick={() => setBuys(false)} className="rounded-sm py-2 text-[12px] font-semibold uppercase tracking-[0.1em]"
          style={!buys ? { background: "color-mix(in srgb, var(--short) 15%, transparent)", color: "var(--short)" } : { color: "var(--text-secondary)" }}>Short</button>
      </div>
      <label className="mt-3 block text-[10px] uppercase tracking-[0.12em] text-[var(--text-dim)]" title="The most you can order is limited by this market's room on your side and by your collateral.">Size ({asset})</label>
      <input data-testid="lean-size-input" className={`${inputCls} mt-1`} style={mono} inputMode="decimal" value={size} onChange={(e) => setTyped(e.target.value)} />
      <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
        <span data-testid="lean-size-notional">{notional !== null ? `≈ ${usd(notional)}` : "Enter a size"}</span>
        {max !== null && max > 0n && <span>max ≈ {qty(max)} {asset}</span>}
      </div>
      {max !== null && max > 0n && (
        <div className="mt-2 grid grid-cols-4 gap-1">
          {[10n, 25n, 50n, 90n].map((p) => (
            <button key={String(p)} data-testid={`lean-size-pct-${p}`} className="rounded-sm border border-[var(--border)] py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)]/40 hover:text-[var(--text)]"
              onClick={() => setTyped(formatUnits((max * p) / 100n, 6, 6))}>{String(p)}%</button>
          ))}
        </div>
      )}
      {gate.quote && <p data-testid="lean-quote" className="mt-3 text-[12px] text-[var(--text-secondary)]">Expected fill about <span style={mono}>{price(gate.quote.px, 4)}</span>; refused if it fills {buys ? "above" : "below"} <span style={mono}>{price(gate.quote.limitPx, 4)}</span>.</p>}
      {feeBps !== undefined && spreadBps !== undefined && <p data-testid="lean-cost-line" className="mt-1 text-[11px] text-[var(--text-dim)]" title="The spread pays whoever backs the market; the fee goes to the market's fee account.">Fee {(Number(feeBps) / 100).toFixed(2)}% + spread about {(Number(spreadBps) / 100).toFixed(2)}%. Check the price before you send.</p>}
      {hedgeText && <p data-testid="lean-hedge-warning" className="mt-3 rounded-sm border border-[var(--warning)]/40 px-3 py-2 text-[12px] text-[var(--warning)]">{hedgeText}</p>}
      {noFree ? <p data-testid="lean-ticket-no-free" className="mt-3 text-[12px] text-[var(--warning)]">Your free collateral is used up by positions in other markets: a new order here may be refused. Close one of them or deposit more.</p> : null}
      {blocked ? <p data-testid="lean-ticket-blocked" className="mt-3 text-[12px] text-[var(--warning)]">{blocked}</p> : gate.block ? <p data-testid="lean-ticket-block" className="mt-3 text-[12px] text-[var(--warning)]">{gate.block}</p> : null}
      {!connected ? <p className="mt-3 text-[12px] text-[var(--text-secondary)]">Connect a wallet to trade.</p> : !hasAccount && a.account !== undefined ? <p data-testid="lean-ticket-need-account" className="mt-3 text-[12px] text-[var(--text-secondary)]">Deposit collateral first (Trading account panel).</p> : null}
      <Button className="mt-3" fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="lean-open-submit" disabled={!canSend} loading={m.busy === "buy" || m.busy === "sell"} onClick={send}>
        {buys ? "Long" : "Short"} {q && q > 0n ? qty(q, 6) : ""} {it.asset ?? ""}
      </Button>
      {it.position && it.riskCfg && (
        <Button className="mt-2" fullWidth variant="secondary" data-testid="lean-close-position" disabled={busy} loading={m.busy === "close position"} onClick={() => void m.closePosition(it.riskCfg!)}>
          Close {it.position.side} ({usd(it.position.notional)})
        </Button>
      )}
      <div className="mt-3"><ActionStatus status={m.status} error={m.actionError} testid="lean-trade-status" /></div>
    </Panel>
  );
};

const MarketInfo: FC<{ it: MarketItem; m: Markets }> = ({ it, m }) => {
  const w = useWalletCompat();
  const accountBusy = useLeanAccount().actions.busy !== null;
  const busy = m.busy !== null || accountBusy;
  return (
    <Panel title="Market info" testid="lean-market-info">
      <p data-testid="lean-funding-line" className="text-[13px] text-[var(--text)]" title="Longs and shorts pay each other this rate every 8 hours so the price stays near the index. Positive: longs pay shorts.">{fundingLine(it.funding, it.position)}</p>
      {it.funding.kind === "relay" && <p className="mt-1 text-[11px] text-[var(--text-dim)]">{fundingLandedLine(it.funding)}</p>}
      {it.limits && <ul data-testid="lean-limits" className="mt-3 list-disc space-y-1 pl-5 text-[12px] text-[var(--text-secondary)]">{limitsLines(it.limits, it.markPrice).map((l) => <li key={l}>{l}</li>)}</ul>}
      {priceSourceLine(it) && <p data-testid="lean-price-source" className="mt-3 text-[12px] text-[var(--text-secondary)]">{priceSourceLine(it)}</p>}
      {it.smoothed && <p data-testid="lean-smoothing" className="mt-1 text-[12px] text-[var(--text-secondary)]">{smoothingLine(it) ?? "Long-tail class: the mark follows a smoothed price (it moves at most a set step per update) so a short spike cannot liquidate you."}</p>}
      {it.riskCfgWarning && <div className="mt-3"><Notice tone="warn">{it.riskCfgWarning}</Notice></div>}
      {it.trading && it.trading.stage !== "ready" && <EnableTradingBox item={it} id={it.address.toBase58().slice(0, 6)} busy={busy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(x) => void m.enableTrading(x)} />}
      {!it.limits && <p className="mt-3 text-[11px] text-[var(--text-dim)]">{EXIT_WINDOW_TEXT}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {it.relayCfg && <Button size="sm" variant="secondary" data-testid="lean-update-funding" disabled={!w.publicKey || busy} onClick={() => void m.updateFunding(it.relayCfg!)} title="Anyone may send the funding update; it normally runs on its own.">Update funding</Button>}
        {it.riskCfg && <Button size="sm" variant="secondary" data-testid="lean-update-limits" disabled={!w.publicKey || busy} onClick={() => void m.updateLimits(it.riskCfg!)}>Refresh limits</Button>}
        <ButtonLink href={`/analytics/${it.address.toBase58()}`} size="sm" variant="secondary">Analytics</ButtonLink>
      </div>
    </Panel>
  );
};

export default function LeanTrade({ market: marketProp }: { market?: string }) {
  const params = useParams<{ slab?: string }>();
  const market = marketProp ?? (params?.slab ? decodeURIComponent(params.slab) : undefined);
  const app = useLeanApp();
  const m = useOrderedMarkets();
  const names = useMarketNames();
  const w = useWalletCompat();
  const router = useRouter();
  const valid = useMemo(() => { try { return market ? new PublicKey(market).toBase58() : null; } catch { return undefined; } }, [market]);
  const it = useMemo(() => {
    if (!m.items) return undefined;
    if (valid) return m.items.find((x) => x.address.toBase58() === valid) ?? null;
    return m.ordered.find((x) => marketGroup(x) === "live" && !isMarketStale(x) && !openBlockLine(x)) ?? m.ordered.find((x) => marketGroup(x) === "live") ?? m.ordered[0] ?? null;
  }, [m.items, m.ordered, valid]);
  const looking = useLookFor(valid && it === null ? valid : null, m.refresh);
  // the picker lists the markets you can open on now (a live price), the ones you hold a position in or created, and the one on screen; not the 70+ others still setting up
  const live = m.ordered.filter((x) => (marketGroup(x) === "live" && !isMarketStale(x)) || !!x.position || (marketGroup(x) !== "ended" && isCreator(x, w.publicKey ?? null)) || x.address.toBase58() === (it?.address.toBase58() ?? valid));
  const name = it ? m.nameOf(it) : valid ? shortKey(valid) : "Trade";
  useEffect(() => { if (it) document.title = `${m.nameOf(it)} ${price(it.markPrice)} | Percolator`; }, [it, m]);

  return (
    <PageShell wide testid="lean-trade-page" eyebrow="TRADE" title={name}
      subtitle={it ? <span className="flex flex-wrap items-center gap-3"><StatusBadge it={it} /><span style={mono}>{shortKey(it.address, 6)}</span><MarketWarnings it={it} />{it.creator ? <span>created by <Link className="underline" href={`/trader/${it.creator.toBase58()}`}>{shortKey(it.creator)}</Link></span> : null}{it.mint ? <span data-testid="lean-token-line" className="flex flex-wrap items-center gap-2">token <MintChip mint={it.mint} />{it.flags?.length ? <span data-testid="lean-token-flags">{flagWords(it.flags).join(", ")}</span> : null}{unitText(it.displaySymbol!.replace(/^(1000|1M)/, ""), it.unitExp!) ? <span>{unitText(it.displaySymbol!.replace(/^(1000|1M)/, ""), it.unitExp!)}</span> : null}</span> : null}</span> : undefined}
      actions={m.items && live.length > 0 ? (
        <select data-testid="lean-market-select" aria-label="Market" className={`${inputCls} w-64`} value={it?.address.toBase58() ?? ""} onChange={(e) => router.push(`/trade/${e.target.value}`)}>
          {live.map((x) => <option key={x.address.toBase58()} value={x.address.toBase58()}>{m.nameOf(x)}{marketGroup(x) !== "live" ? " (not trading)" : openBlockLine(x) ? " (closes only)" : ""}</option>)}
        </select>
      ) : undefined}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {valid === undefined ? <Empty testid="lean-trade-bad-address" title="That is not a market address."><Link className="underline" href="/markets">Browse markets</Link></Empty>
          : it === undefined ? <div data-testid="lean-trade-loading" className="h-64 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />
          : it === null && valid && (listIncomplete(m.items) || feedUnchecked(m.items, valid)) ? <Empty testid="lean-trade-unread" title="This market could not be loaded right now. The page keeps trying; nothing is lost." />
          : it === null && looking ? <Empty testid="lean-trade-looking" title="Looking for this market. A new one shows up within a few seconds." />
          : it === null ? <Empty testid="lean-trade-not-found" title={valid ? "Market not found on this deployment." : listPartial(m.items) ? "Markets could not be loaded right now. The page keeps trying." : "No markets yet."}><Link className="underline" href={valid ? "/markets" : "/create"}>{valid ? "Browse markets" : "Launch the first one"}</Link></Empty>
          : (
            <>
              <Panel testid="lean-market-header">
                <StatGrid cols={6}>
                  <Stat label="Mark" testid="lean-mark" value={price(it.markPrice)} />
                  <Stat label="Funding 8h" testid="lean-funding" value={fundingText(it)} hint="Positive: longs pay shorts" />
                  <Stat label="Open interest L / S" value={it.limitsInput ? `${qty(it.limitsInput.market.oiLong, 3)} / ${qty(it.limitsInput.market.oiShort, 3)}` : "–"} />
                  <Stat label="Max leverage" value={maxLevText(it)} hint="The most you can use today depends on how much liquidity backs this market." />
                  <Stat label="Margins IM / MM" value={it.margins ? `${(Number(it.margins.imBps) / 100).toFixed(1)}% / ${(Number(it.margins.mmBps) / 100).toFixed(1)}%` : "–"} />
                  <Stat label="Your position" testid="lean-my-position" tone={it.position ? (it.position.side === "long" ? "long" : "short") : null} value={it.position ? `${it.position.side} ${usd(it.position.notional)}` : "–"} />
                </StatGrid>
              </Panel>
              {isMarketStale(it)
                ? <Notice tone="warn" testid="lean-paused">{staleLine(it)}</Notice>
                : <>
                  {it.halted && <Notice tone="warn" testid="lean-halted">The price relay is halted: opening is paused. Closes still work.</Notice>}
                  {it.funding.kind === "relay" && it.funding.dtSlots > 750n && <Notice tone="warn" testid="lean-stale">The price has not updated for about {slotsAge(it.funding.dtSlots)}. Funding and the mark are not moving. Do not rely on this rate.</Notice>}
                </>}
              {openBlockLine(it) && <Notice tone="warn" testid="lean-price-warning">{openBlockLine(it)}</Notice>}
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                <div className="flex min-w-0 flex-col gap-4">
                  <MarketInfo it={it} m={m} />
                  <PositionsTable />
                  <HistoryTable market={it.address.toBase58()} title="Recent trades in this market" testid="lean-market-trades" limit={12} />
                  {w.publicKey && <HistoryTable trader={w.publicKey.toBase58()} title="Your trades" testid="lean-history" limit={25} names={names} />}
                  <LiquidationsTable market={it.address.toBase58()} names={names} />
                </div>
                {/* on a phone the order ticket comes first (it was after the whole market history); from lg it is the right-hand column */}
                <div data-testid="lean-trade-side" className="order-first flex flex-col gap-4 lg:order-none">
                  <Ticket it={it} m={m} />
                  <AccountPanel compact />
                </div>
              </div>
            </>
          )}
      </DeploymentGate>
    </PageShell>
  );
}
