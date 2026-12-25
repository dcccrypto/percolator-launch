"use client";

/** /analytics (overview of all markets) and /analytics/<market> on the Lean engine: market stats, a price line from the indexer's fills, volume, trades, liquidations. */
import { useMemo } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { useLeanApp } from "../LeanAppProvider";
import { HistoryTable, LiquidationsTable, StatusBadge, fundingText, maxLevText, openInterestNotional, useLiquidations, useMarketNames, useOrderedMarkets } from "../shared";
import { DeploymentGate, Empty, Notice, PageShell, Panel, Stat, StatGrid, mono, shortKey, tdCls, thCls, usd } from "../ui";
import { tokenPxText, tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { MarketImg } from "../TokenImg";
import { MarkPx } from "../displayMarks";
import { MarketNotes } from "../../addons/UserTokenNotes";

const DAY = 24 * 3600 * 1000;
const notionalOf = (t: IndexerTrade): number => (t.size === null || t.price === null ? 0 : (Math.abs(Number(t.size)) / 1e6) * t.price);
const within24h = (t: IndexerTrade): boolean => !!t.created_at && Date.now() - Date.parse(t.created_at) <= DAY;
const money = (v: number): string => `$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const pct = (v: bigint): string => `${(Number(v) / 100).toFixed(2)}%`;

/** price over time as a plain SVG line; needs two or more fills */
function PriceLine({ rows, per }: { rows: IndexerTrade[]; /** tokens in one unit of the market */ per: bigint }) {
  const pts = useMemo(() => rows.filter((r) => r.price !== null && r.created_at).map((r) => ({ t: Date.parse(r.created_at!), p: r.price as number })).sort((a, b) => a.t - b.t), [rows]);
  if (pts.length < 2) return <p data-testid="lean-analytics-chart-empty" className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">Not enough fills yet to draw a price line. It needs at least two.</p>;
  const W = 800, H = 220, PX = 8, PY = 14;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const lo = Math.min(...pts.map((p) => p.p)), hi = Math.max(...pts.map((p) => p.p));
  const x = (t: number) => PX + (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * (W - 2 * PX));
  const y = (p: number) => H - PY - (hi === lo ? 0.5 : (p - lo) / (hi - lo)) * (H - 2 * PY);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join(" ");
  const up = pts[pts.length - 1].p >= pts[0].p;
  const fmt = (v: number) => tokenPxText(BigInt(Math.round(v * 1e6)), per);
  return (
    <div className="px-4 pb-4">
      <svg data-testid="lean-analytics-chart" viewBox={`0 0 ${W} ${H}`} className="h-[220px] w-full" role="img" aria-label="Fill price over time" preserveAspectRatio="none">
        <line x1={PX} x2={W - PX} y1={y(hi)} y2={y(hi)} stroke="var(--border)" strokeDasharray="3 4" />
        <line x1={PX} x2={W - PX} y1={y(lo)} y2={y(lo)} stroke="var(--border)" strokeDasharray="3 4" />
        <path d={d} fill="none" stroke={up ? "var(--long)" : "var(--short)"} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-[var(--text-dim)]" style={mono}>
        <span>low {fmt(lo)}</span><span>{pts.length} fills, {new Date(t0).toLocaleString()} to {new Date(t1).toLocaleString()}</span><span>high {fmt(hi)}</span>
      </div>
    </div>
  );
}

function MarketAnalytics({ it, name }: { it: MarketItem; name: string }) {
  const names = useMarketNames();
  const addr = it.address.toBase58();
  const t = useIndexerTrades({ market: addr, limit: 500 });
  const day = t.rows?.filter(within24h);
  const vol = day?.reduce((s, r) => s + notionalOf(r), 0);
  const line = it.margins ? (it.bySeat ? closeLine(it.margins, !!it.limitsInput?.book) : it.margins.mmBps) : null;
  const li = it.limitsInput?.market, lim = it.limits;
  const oiNote = (v: bigint | undefined) => (v === undefined ? "–" : usd((v * it.markPrice) / 1_000_000n, 0));
  return (
    <>
      <Panel testid="lean-analytics-stats" title="Market" right={<StatusBadge it={it} />}>
        <StatGrid cols={4}>
          <Stat label="Mark" testid="lean-analytics-mark" value={<MarkPx it={it} />} />
          <Stat label="Funding 8h" testid="lean-analytics-funding" value={fundingText(it)} hint="Positive: longs pay shorts" />
          <Stat label="Open interest long" testid="lean-analytics-oi-long" value={lim ? `${tokenQtyText(lim.usersLong, tokensPer(it), 3)} (${oiNote(lim.usersLong)})` : "–"} hint="What traders hold. The market's liquidity takes the other side of the difference" />
          <Stat label="Open interest short" testid="lean-analytics-oi-short" value={lim ? `${tokenQtyText(lim.usersShort, tokensPer(it), 3)} (${oiNote(lim.usersShort)})` : "–"} hint="What traders hold. The market's liquidity takes the other side of the difference" />
          <Stat label="Max leverage" testid="lean-analytics-maxlev" value={maxLevText(it)} />
          <Stat label="Margins IM / MM" testid="lean-analytics-margins" value={it.margins ? `${(Number(it.margins.imBps) / 100).toFixed(1)}% / ${(Number(line) / 100).toFixed(1)}%` : "–"} />
          <Stat label="Trade fee" testid="lean-analytics-fee" value={it.margins ? pct(it.margins.tradeFeeBps) : "–"} />
          <Stat label="Room to buy / sell" testid="lean-analytics-room" value={lim ? `${tokenQtyText(lim.roomBuy, tokensPer(it), 3)} / ${tokenQtyText(lim.roomSell, tokensPer(it), 3)}` : "–"} hint="How much a taker can still buy or sell before this market's capacity refuses" />
        </StatGrid>
      </Panel>
      <Panel testid="lean-analytics-activity" title="Activity (24 h)">
        {!t.enabled ? <p className="text-[13px] text-[var(--text-secondary)]">No indexer is configured for this build.</p> : (
          <StatGrid cols={3}>
            <Stat label="Volume 24h" testid="lean-analytics-volume" value={vol === undefined ? (t.error ? "–" : "…") : money(vol)} hint="Sum of size times fill price over the latest 500 fills" />
            <Stat label="Trades 24h" testid="lean-analytics-trades" value={day === undefined ? (t.error ? "–" : "…") : day.length} />
            <Stat label="Fills loaded" value={t.rows ? t.rows.length : "–"} />
          </StatGrid>
        )}
        {t.error && <p className="mt-2 text-[12px] text-[var(--short)]">{t.error}</p>}
      </Panel>
      <Panel testid="lean-analytics-price" title="Price (fills)" pad={false}>
        {!t.enabled ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">No indexer is configured for this build.</p> : !t.rows ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{t.error ?? "Loading…"}</p> : <PriceLine rows={t.rows} per={tokensPer(it)} />}
      </Panel>
      <HistoryTable market={addr} title="Recent trades" testid="lean-analytics-history" limit={25} names={names} />
      <LiquidationsTable market={addr} names={names} testid="lean-analytics-liquidations" />
      <p className="text-[12px]"><Link className="underline" href={`/trade/${addr}`}>Trade {name}</Link></p>
    </>
  );
}

function Overview() {
  const m = useOrderedMarkets();
  const names = useMarketNames();
  const t = useIndexerTrades({ limit: 1000 }, 30_000);
  const liq = useLiquidations({});
  const live = m.ordered.filter((x) => marketGroup(x) === "live");
  const stats = useMemo(() => {
    const per = new Map<string, { vol: number; n: number }>();
    for (const r of t.rows ?? []) {
      if (!within24h(r)) continue;
      const e = per.get(r.slab_address) ?? { vol: 0, n: 0 };
      e.vol += notionalOf(r); e.n += 1; per.set(r.slab_address, e);
    }
    return per;
  }, [t.rows]);
  const totalVol = [...stats.values()].reduce((s, e) => s + e.vol, 0), totalN = [...stats.values()].reduce((s, e) => s + e.n, 0);
  const oi = live.reduce((s, it) => s + (openInterestNotional(it) ?? 0n), 0n);
  const count = (g: string) => m.ordered.filter((x) => marketGroup(x) === g).length;
  const settingUp = m.ordered.filter((x) => marketGroup(x) === "pending" && x.trading).length;
  const shownRows = m.ordered.filter((x) => marketGroup(x) === "live" || (stats.get(x.address.toBase58())?.n ?? 0) > 0);
  const hidden = m.ordered.length - shownRows.length;
  const idx = (v: string | number) => (!t.enabled ? "–" : t.rows ? v : t.error ? "–" : "…");
  return (
    <>
      <Panel title="All markets" testid="lean-analytics-totals">
        <StatGrid cols={6}>
          <Stat label="Open interest" testid="lean-analytics-total-oi" value={m.items ? usd(oi, 0) : "…"} />
          <Stat label="Volume 24h" testid="lean-analytics-total-volume" value={idx(money(totalVol))} hint="From the latest 1,000 trades" />
          <Stat label="Trades 24h" testid="lean-analytics-total-trades" value={idx(totalN)} />
          <Stat label="Trading" testid="lean-analytics-n-live" value={m.items ? count("live") : "…"} />
          <Stat label="Setting up" testid="lean-analytics-n-setup" value={m.items ? settingUp : "…"} />
          <Stat label="Ended" testid="lean-analytics-n-ended" value={m.items ? count("ended") : "…"} />
        </StatGrid>
        <div className="mt-4"><StatGrid cols={6}><Stat label="Liquidations recorded" testid="lean-analytics-total-liquidations" value={liq.rows ? liq.rows.length : liq.error ? "–" : "…"} /></StatGrid></div>
        {t.error && <p className="mt-2 text-[12px] text-[var(--short)]">{t.error}</p>}
      </Panel>
      {(m.error || m.addonsError) && !m.items ? <Notice tone="error" testid="lean-analytics-error">{m.error ?? m.addonsError} It retries on its own.</Notice>
        : !m.items ? <div data-testid="lean-analytics-loading" className="h-40 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />
        : m.ordered.length === 0 ? (listPartial(m.items) ? <Empty testid="lean-analytics-unread" title="Markets could not be loaded right now. The page keeps trying." /> : <Empty testid="lean-analytics-empty" title="No markets yet.">Nothing to analyse until a market is launched.</Empty>)
        : (
          <Panel title="Markets" testid="lean-analytics-markets" pad={false}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead><tr><th className={thCls}>Market</th><th className={`${thCls} text-right`}>Mark</th><th className={`${thCls} text-right`}>Open interest</th><th className={`${thCls} text-right`}>Volume 24h</th><th className={`${thCls} text-right`}>Trades 24h</th><th className={`${thCls} text-right`}>Status</th></tr></thead>
                <tbody>
                  {shownRows.map((it) => {
                    const a = it.address.toBase58(), s = stats.get(a);
                    return (
                      <tr key={a} data-testid="lean-analytics-row" data-market={a} className="border-t border-[var(--border)]">
                        <td className={tdCls}><Link className="hover:text-[var(--accent-text)]" href={`/analytics/${a}`}><span className="inline-flex items-center gap-1.5 align-middle"><MarketImg it={it} size={18} />{m.nameOf(it)}</span></Link><MarketNotes it={it} /></td>
                        <td className={`${tdCls} text-right`} style={mono}><MarkPx it={it} /></td>
                        <td className={`${tdCls} text-right`} style={mono}>{(() => { const o = openInterestNotional(it); return o === null ? "–" : usd(o, 0); })()}</td>
                        <td className={`${tdCls} text-right`} style={mono}>{!t.rows ? "–" : money(s?.vol ?? 0)}</td>
                        <td className={`${tdCls} text-right`} style={mono}>{!t.rows ? "–" : s?.n ?? 0}</td>
                        <td className={`${tdCls} text-right`}><StatusBadge it={it} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {hidden > 0 && <p data-testid="lean-analytics-hidden" className="border-t border-[var(--border)] px-4 py-3 text-[12px] text-[var(--text-dim)]">{hidden} more markets are still setting up or have ended, with no trades in the last 24 h. <Link className="underline" href="/markets">See all markets</Link></p>}
          </Panel>
        )}
      {/* every liquidation the indexer has, all markets, newest first */}
      <LiquidationsTable names={names} />
    </>
  );
}

export default function LeanAnalytics({ market: marketProp }: { market?: string } = {}) {
  const params = useParams<{ slab?: string }>();
  const raw = marketProp ?? (params?.slab ? decodeURIComponent(params.slab) : undefined);
  const app = useLeanApp();
  const m = useOrderedMarkets();
  const valid = useMemo(() => { if (!raw) return null; try { return new PublicKey(raw).toBase58(); } catch { return undefined; } }, [raw]);
  const it = useMemo(() => (valid && m.items ? m.items.find((x) => x.address.toBase58() === valid) ?? null : undefined), [valid, m.items]);
  const name = it ? m.nameOf(it) : valid ? shortKey(valid) : "All markets";
  return (
    <PageShell wide testid="lean-analytics-page" eyebrow="ANALYTICS" title={valid ? <>{name}<span className="font-normal"> analytics</span></> : "Analytics"}
      subtitle={valid ? <Link className="underline" href="/analytics">All markets</Link> : "Open interest, volume and activity across this deployment's markets. Volume and trade counts come from the indexer's latest fills."}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {valid === undefined ? <Empty testid="lean-analytics-bad-address" title="That is not a market address."><Link className="underline" href="/analytics">All markets</Link></Empty>
          : valid === null ? <Overview />
          : it === undefined ? <div data-testid="lean-analytics-loading" className="h-64 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />
          : it === null ? <Empty testid="lean-analytics-not-found" title="Market not found on this deployment."><Link className="underline" href="/analytics">All markets</Link></Empty>
          : <><MarketNotes it={it} /><MarketAnalytics it={it} name={name} /></>}
      </DeploymentGate>
    </PageShell>
  );
}
