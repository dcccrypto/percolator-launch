"use client";

/**
 * /analytics (all markets) and /analytics/<market>: what is held and traded. One main figure, longs against shorts true to size, and the rest as a row of figures. What comes from the trade history
 * (volume, trades, liquidations, the line of the trades' prices) is there only where there is a history; without one a single sentence says so.
 */
import { useMemo, type FC, type ReactNode } from "react";
import { Link } from "@/components/lean/kit/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { listPartial, closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { useIndexerTrades, type IndexerTrade } from "@/hooks/lean/useLeanIndexer";
import { flagWords, shortMint } from "@/lib/feeds/client";
import { MarketWarnings } from "../../addons/UserTokenNotes";
import { marketWarnings } from "@/lib/engine/addons/views/user-price";
import { SidesBar, type Sides } from "../../scale";
import { useLeanApp } from "../LeanAppProvider";
import { FUNDING_SAYS, fundingText, maxLevText, openInterestNotional, openInterestSides, stateOf, useLiquidations, useOrderedMarkets } from "../shared";
import { Liquidations, Trades } from "../terminal/Trades";
import { rounded, roomOf, roomText } from "../markets/figures";
import { DeploymentGate, Empty, Retrying, shortKey } from "../ui";
import { tokenQtyText, tokensPer, type Per } from "@/lib/engine/per-token";
import { ButtonLink, Card, DataTable, Figure, MarketLabel, Notice, Page, Skeleton, Stat, StatTile, StatusWord, moneyText, priceText, type Column } from "../../kit";
import { MarkPx } from "../displayMarks";

const U = 1_000_000n;
const DAY = 24 * 3600 * 1000;
const notionalOf = (t: IndexerTrade): number => (t.size === null || t.price === null ? 0 : (Math.abs(Number(t.size)) / 1e6) * t.price);
const within24h = (t: IndexerTrade): boolean => !!t.created_at && Date.now() - Date.parse(t.created_at) <= DAY;
const pct = (v: bigint, dp = 2): string => `${(Number(v) / 100).toFixed(dp)}%`;
/** what traders hold on each side, in dollars; without a price it is not known */
const sidesOf = (it: MarketItem): Sides | null => (it.markPrice > 0n ? openInterestSides(it) : null);

const when = (t: number): string => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** price over time as a plain SVG line; needs two or more fills */
function PriceLine({ rows, per }: { rows: IndexerTrade[]; /** tokens in one unit of the market */ per: Per }) {
  const pts = useMemo(() => rows.filter((r) => r.price !== null && r.created_at).map((r) => ({ t: Date.parse(r.created_at!), p: r.price as number })).sort((a, b) => a.t - b.t), [rows]);
  if (pts.length < 2) return <p data-testid="lean-analytics-chart-empty" className="px-4 pb-4 text-body text-soft">No line yet: it needs two trades.</p>;
  const W = 800, H = 220, PX = 8, PY = 14;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const lo = Math.min(...pts.map((p) => p.p)), hi = Math.max(...pts.map((p) => p.p));
  const x = (t: number) => PX + (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * (W - 2 * PX));
  const y = (p: number) => H - PY - (hi === lo ? 0.5 : (p - lo) / (hi - lo)) * (H - 2 * PY);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join(" ");
  const up = pts[pts.length - 1].p >= pts[0].p;
  /* not through whole millionths: a small token's price would be nothing */ const fmt = (v: number) => priceText(per === null ? null : v / Number(per));
  return (
    <div className="px-4 pb-4">
      <svg data-testid="lean-analytics-chart" viewBox={`0 0 ${W} ${H}`} className="h-[220px] w-full" role="img" aria-label="The price of the trades over time" preserveAspectRatio="none">
        <line x1={PX} x2={W - PX} y1={y(hi)} y2={y(hi)} stroke="var(--border)" strokeDasharray="3 4" />
        <line x1={PX} x2={W - PX} y1={y(lo)} y2={y(lo)} stroke="var(--border)" strokeDasharray="3 4" />
        <path d={d} fill="none" stroke={up ? "var(--long)" : "var(--short)"} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-label text-soft">
        <span>low <span className="fig">{fmt(lo)}</span></span><span className="max-sm:hidden">{pts.length} trades, {when(t0)} to {when(t1)}</span><span>high <span className="fig">{fmt(hi)}</span></span>
      </div>
    </div>
  );
}

/** how many; undefined = on its way, null = not known */
const Count: FC<{ n: number | null | undefined }> = ({ n }) => (n === undefined ? <Skeleton w="4ch" /> : <span className="fig text-cell">{n === null ? "–" : n.toLocaleString("en-US")}</span>);
/** the row of figures under the main one. On a phone two beside each other */
const Row: FC<{ children: ReactNode; testid?: string }> = ({ children, testid }) => <div data-testid={testid} className="flex flex-wrap gap-x-10 gap-y-4 px-4 pb-4 max-md:grid max-md:grid-cols-2 max-md:gap-x-6 max-md:[&>*]:whitespace-normal">{children}</div>;
/** longs against shorts, with what each side holds under its end */
const BothSides: FC<{ v: Sides | null; testid?: string; words: (side: "long" | "short") => ReactNode }> = ({ v, testid, words }) => (
  <div className="max-w-[720px] px-4 pb-5">
    <SidesBar v={v} testid={testid} className="!h-2" />
    <div className="mt-1.5 flex justify-between gap-4 text-body"><span className="text-long">Long <span className="fig text-ink">{words("long")}</span></span><span className="text-right text-short">Short <span className="fig text-ink">{words("short")}</span></span></div>
  </div>
);
const NoHistory: FC = () => <Notice testid="lean-analytics-no-history" className="border-t border-line px-4 py-3">Volume, trades and liquidations need a trade history. There is none on this network.</Notice>;

function MarketAnalytics({ it }: { it: MarketItem }) {
  const addr = it.address.toBase58();
  const t = useIndexerTrades({ market: addr, limit: 500 });
  const day = t.rows?.filter(within24h);
  const vol = day?.reduce((s, r) => s + notionalOf(r), 0);
  const line = closeLineOf(it);
  const lim = it.limits, unit = it.asset ?? "tokens", per = tokensPer(it), sides = sidesOf(it);
  // as in the market list: "full", "none" where nothing can be opened now, a dash without a price
  const room = (buys: boolean) => { const said = roomText(it, buys, false), q = roomOf(it, buys); return said.startsWith("$") && q !== null ? <>{said} <span className="font-normal text-soft">{tokenQtyText((q * U) / it.markPrice, per, 3)} {unit}</span></> : said; };
  const state = stateOf(it);
  const soon = <T,>(v: T | undefined): T | null | undefined => v ?? (t.error ? null : undefined);
  return (
    <>
      <div data-testid="lean-analytics-stats">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-1 px-4 pb-4"><StatTile size="lg" label="Price" testid="lean-analytics-mark" value={<MarkPx it={it} />} /><div className="pb-1">{state.word === "Trading" ? null : <span data-testid="market-status" data-group={state.group}><StatusWord tone={state.tone} title={state.why}>{state.word}</StatusWord></span>}<MarketWarnings it={it} /></div></div>
        <BothSides v={sides} testid="lean-analytics-sides" words={(side) => (
          <span data-testid={`lean-analytics-oi-${side}`}>{lim ? <>{moneyText(rounded(sides && sides[side]), { whole: true })} <span className="text-soft max-sm:block">{tokenQtyText(side === "long" ? lim.usersLong : lim.usersShort, per, 3)} {unit}</span></> : "–"}</span>)} />
        <Row>
          <Stat label="Room to open long" testid="lean-analytics-room" help="How much can still be opened on each side before the vault is full.">{room(true)}</Stat>
          <Stat label="Room to open short" testid="lean-analytics-room-short">{room(false)}</Stat>
          <Stat label="Funding 1h" testid="lean-analytics-funding" help={`${FUNDING_SAYS}.`}>{fundingText(it, 1)}</Stat>
          <Stat label="Leverage" testid="lean-analytics-maxlev">{maxLevText(it)}</Stat>
          <Stat label="Your money" testid="lean-analytics-margins" help="The part of a position's size that has to be your own money: when it opens, and at least while it is open.">{it.margins ? <>{pct(it.margins.imBps, 1)} to open, <span className="whitespace-nowrap">{pct(line!, 1)} to keep</span></> : "–"}</Stat>
          <Stat label="Trading fee" testid="lean-analytics-fee">{it.margins ? pct(it.margins.tradeFeeBps) : "–"}</Stat>
          {t.enabled ? <Stat label="Volume 24h" testid="lean-analytics-volume" help="From the latest 500 trades."><Figure kind="money" whole v={soon(vol)} /></Stat> : null}
          {t.enabled ? <Stat label="Trades 24h" testid="lean-analytics-trades"><Count n={soon(day?.length)} /></Stat> : null}
        </Row>
        {/* the figures of the last answer stay; without any the box below says why */}
        {t.error && t.rows ? <p data-testid="lean-analytics-trades-error" className="px-4 pb-4 text-soft">{t.error}</p> : null}
      </div>
      {!t.enabled ? <NoHistory /> : (
        <>
          <Card testid="lean-analytics-price" title="Price of the trades">{t.rows ? <PriceLine rows={t.rows} per={per} /> : t.error ? <p className="px-4 pb-4 text-soft">{t.error}</p> : <div className="px-4 pb-4"><Skeleton h={220} /></div>}</Card>
          <Card title="Trades"><Trades market={addr} limit={25} testid="lean-analytics-history" /></Card>
          <Card title="Liquidations"><Liquidations market={addr} testid="lean-analytics-liquidations" /></Card>
        </>
      )}
    </>
  );
}

function Overview() {
  const m = useOrderedMarkets();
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
  // what is not known is not counted as nothing: the line under the sum says how many markets are in it
  const held = live.flatMap((it) => { const v = it.markPrice > 0n ? openInterestNotional(it) : null; return v === null ? [] : [v]; }), oi = held.reduce((s, v) => s + v, 0n);
  // of a part there are no true lengths: a market that is not known takes the bar away
  const each = live.map(sidesOf), all = each.length && each.every((x) => x !== null) ? each.reduce<Sides>((s, x) => ({ long: s.long + x!.long, short: s.short + x!.short }), { long: 0n, short: 0n }) : null;
  const shownRows = m.ordered.filter((x) => marketGroup(x) === "live" || (stats.get(x.address.toBase58())?.n ?? 0) > 0);
  const hidden = m.ordered.length - shownRows.length;
  const of = (it: MarketItem) => (t.rows ? stats.get(it.address.toBase58()) ?? { vol: 0, n: 0 } : t.error ? null : undefined);
  const most = shownRows.reduce((s, it) => { const x = sidesOf(it); return x && x.long + x.short > s ? x.long + x.short : s; }, 0n);
  const columns: Column<MarketItem>[] = [
    { id: "market", label: "Market", phone: "lead", sort: (it) => m.nameOf(it), cell: (it) => { const s = stateOf(it); return (
      <MarketLabel it={it} name={m.nameOf(it)} text="s" sub={s.group !== "live" || s.tone === "warn" || it.mint || marketWarnings(it).length ? <>
        {s.word === "Trading" ? null : <span data-testid="market-status" data-group={s.group}><StatusWord tone={s.tone} title={s.why}>{s.word}</StatusWord></span>}
        {it.mint ? <>{s.word === "Trading" ? null : " · "}{[`mint ${shortMint(it.mint)}`, ...flagWords(it.flags ?? [])].join(" · ")}</> : null}
        <MarketWarnings it={it} /></> : undefined} />); } },
    { id: "mark", label: "Price", phone: "side", cell: (it) => <span className="fig"><MarkPx it={it} />{it.markPrice > 0n ? <span className="block text-label text-soft md:hidden">{moneyText(rounded(openInterestNotional(it)), { whole: true })} <span className="font-sans">open</span></span> : null}</span> },
    { id: "oi", label: "Open interest", phone: "hide", sort: openInterestNotional, cell: (it) => <Figure kind="money" whole v={rounded(it.markPrice > 0n ? openInterestNotional(it) : null)} /> },
    { id: "sides", label: "Long and short", title: "The length is what traders hold, against the largest market of the list", align: "left", width: "28%", phone: "foot", cell: (it) => { const x = sidesOf(it); return x && !(x.long + x.short) ? <span className="sr-only">nothing held</span> : <span className="block md:min-w-32"><SidesBar v={x} of={most} className="max-md:my-1" /></span>; } },
    { id: "funding", label: "Funding 1h", from: "lg", phone: "hide", title: FUNDING_SAYS, sort: (it) => (it.funding.kind === "relay" ? it.funding.rateE6 : null), cell: (it) => <span className="fig text-cell">{fundingText(it, 1)}</span> },
    ...(t.enabled ? [
      { id: "volume", label: "Volume 24h", sort: (it) => of(it)?.vol, cell: (it) => <Figure kind="money" whole v={of(it) && of(it)!.vol} /> },
      { id: "trades", label: "Trades 24h", sort: (it) => of(it)?.n, cell: (it) => <Count n={of(it) && of(it)!.n} /> },
    ] satisfies Column<MarketItem>[] : []),
  ];
  const soon = <T,>(v: T): T | null | undefined => (t.rows ? v : t.error ? null : undefined);
  return (
    <>
      <div data-testid="lean-analytics-totals">
        <div className="px-4 pb-4"><StatTile size="lg" label="Open interest" testid="lean-analytics-total-oi" value={!m.items ? undefined : (live.length || listPartial(m.items)) && !held.length ? null : moneyText(rounded(oi), { whole: true })} sub={!m.items || !live.length ? undefined : held.length === live.length ? `in ${live.length} market${live.length === 1 ? "" : "s"}` : held.length ? `in ${held.length} of ${live.length} markets; the rest could not be read` : "Could not be read just now"} help="What is held on the larger side of every market, at the price now." /></div>
        {all ? <BothSides v={all} testid="lean-analytics-sides" words={(side) => moneyText(rounded(all[side]), { whole: true })} /> : null}
        {t.enabled ? (
          <Row>
            <Stat label="Volume 24h" testid="lean-analytics-total-volume" help="From the latest 1,000 trades."><Figure kind="money" whole v={soon(totalVol)} /></Stat>
            <Stat label="Trades 24h" testid="lean-analytics-total-trades"><Count n={soon(totalN)} /></Stat>
            <Stat label="Liquidations" testid="lean-analytics-total-liquidations" help="All that are recorded.">{liq.rows ? liq.rows.length : liq.error || liq.off ? "–" : "…"}</Stat>
          </Row>
        ) : null}
        {t.error ? <p data-testid="lean-analytics-trades-error" className="px-4 pb-4 text-soft">{t.error}</p> : null}
      </div>
      {(m.error || m.addonsError) && !m.items ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-analytics-error" />
        : !m.items ? <div data-testid="lean-analytics-loading" className="px-4"><Skeleton className="h-40 w-full" /></div>
        : m.ordered.length === 0 ? (listPartial(m.items) ? <Empty testid="lean-analytics-unread" title="Markets could not be loaded right now. The page keeps trying." /> : <Empty testid="lean-analytics-empty" title="No markets yet.">Nothing to analyse until a market is launched.</Empty>)
        : (
          <Card title="Markets" count={shownRows.length} testid="lean-analytics-markets">
            <DataTable label="Markets" rows={shownRows} columns={columns} rowKey={(it) => it.address.toBase58()} href={(it) => `/analytics/${it.address.toBase58()}`} rowTestid="lean-analytics-row" rowProps={(it) => ({ "data-market": it.address.toBase58() })} />
            {hidden > 0 && <p data-testid="lean-analytics-hidden" className="border-t border-line px-4 py-3 text-soft">{hidden} more {hidden === 1 ? "is" : "are"} not trading. <Link className="text-act hover:underline" href="/markets">See all markets</Link></p>}
          </Card>
        )}
      {/* every liquidation of the history, all markets, newest first */}
      {liq.off ? <NoHistory /> : <Card title="Liquidations"><Liquidations /></Card>}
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
  const back = <Link className="text-act hover:underline" href="/analytics">All markets</Link>;
  return (
    <Page testid="lean-analytics-page" title={it ? <MarketLabel it={it} name={name} size={32} text="l" /> : valid ? name : "Analytics"}
      sub={valid ? <>{back}{it?.mint ? <span className="text-label"> · {[`mint ${shortMint(it.mint)}`, ...flagWords(it.flags ?? [])].join(" · ")}</span> : null}</> : undefined}
      actions={it ? <ButtonLink href={`/trade/${it.address.toBase58()}`} kind="act" className="min-w-0 max-w-[min(100%,360px)] shrink!">Trade {name}</ButtonLink> : undefined}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {valid === undefined ? <Empty testid="lean-analytics-bad-address" title="That is not a market address.">{back}</Empty>
          : valid === null ? <Overview />
          : it === undefined ? <div data-testid="lean-analytics-loading" className="px-4"><Skeleton className="h-64 w-full" /></div>
          : it === null ? <Empty testid="lean-analytics-not-found" title="There is no market at this address.">{back}</Empty>
          : <MarketAnalytics it={it} />}
      </DeploymentGate>
    </Page>
  );
}
