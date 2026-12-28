"use client";

/** /trader/<wallet> on the Lean engine: public profile of any wallet, from the indexer */
import { useMemo } from "react";
import { Link } from "@/components/lean/kit/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { noTrade, tradedOf } from "@/lib/engine/index/trade-rows";
import { useLeanApp } from "../LeanAppProvider";
import { StatusBadge, useOrderedMarkets } from "../shared";
import { Trades } from "../terminal/Trades";
import { DeploymentGate, Empty, RETRYING_TEXT, PageShell, Panel, Stat, StatGrid, mono, shortKey } from "../ui";
import { moneyText, ring } from "../../kit";
import { MarketNotes } from "../../addons/UserTokenNotes";
import { feedUnchecked, listIncomplete } from "@/lib/engine/addons/views/read";

function parseKey(s: string | undefined): PublicKey | null { try { return s ? new PublicKey(s) : null; } catch { return null; } }
const fmtTime = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "–");

function Profile({ wallet }: { wallet: string }) {
  const t = useIndexerTrades({ trader: wallet, limit: 500 });
  const m = useOrderedMarkets();
  const s = useMemo(() => {
    const rows = t.rows;
    if (!rows) return null;
    const trades = rows.filter((r) => !noTrade(r)), sum = tradedOf(trades);
    let first: number | null = null, last: number | null = null;
    const mk = new Set<string>();
    for (const r of trades) {
      mk.add(r.slab_address);
      const at = r.created_at ? Date.parse(r.created_at) : NaN;
      if (!Number.isNaN(at)) { first = first === null ? at : Math.min(first, at); last = last === null ? at : Math.max(last, at); }
    }
    return { count: sum.n, vol: sum.usd, markets: mk.size, first: first === null ? undefined : new Date(first).toISOString(), last: last === null ? undefined : new Date(last).toISOString() };
  }, [t.rows]);
  const created = m.ordered.filter((it) => it.creator?.toBase58() === wallet);
  const capped = (t.rows?.length ?? 0) >= 500;
  return (
    <>
      {/* without an indexer the list below says so, once */}
      {!t.enabled ? null : <Panel testid="lean-trader-stats">
        {t.error && !s ? <p className="text-soft">{t.error}</p> : (
          <StatGrid cols={5}>
            <Stat label="Trades" testid="lean-trader-trades" value={s ? `${s.count}${capped ? "+" : ""}` : "…"} />
            <Stat label="Volume" testid="lean-trader-volume" value={s ? moneyText(s.vol, { whole: (s.vol ?? 0) >= 1_000 }) : "…"} />
            <Stat label="Markets traded" testid="lean-trader-markets" value={s ? String(s.markets) : "…"} />
            <Stat label="First trade" testid="lean-trader-first" value={s ? <span className="font-sans text-body">{fmtTime(s.first)}</span> : "…"} />
            <Stat label="Last trade" testid="lean-trader-last" value={s ? <span className="font-sans text-body">{fmtTime(s.last)}</span> : "…"} />
          </StatGrid>
        )}
        {capped ? <p className="mt-3 text-label text-soft">Based on the latest 500 trades.</p> : null}
      </Panel>}
      <Panel title="Trades" pad={false}><Trades trader={wallet} limit={50} testid="lean-trader-history" label="Trades of this wallet" /></Panel>
      <Panel title="Markets launched" testid="lean-trader-created" pad={false}>
        {!m.items ? <p className="px-4 pb-3 text-soft">{m.error ? RETRYING_TEXT : "Loading…"}</p> : created.length === 0 && (listIncomplete(m.items) || feedUnchecked(m.items, wallet)) ? (
          <p data-testid="lean-trader-created-unread" className="px-4 pb-3 text-soft">This wallet's markets could not be loaded right now. It retries on its own.</p>
        ) : created.length === 0 ? (
          <p data-testid="lean-trader-created-empty" className="px-4 pb-3 text-soft">No markets launched by this wallet.</p>
        ) : created.map((it) => (
          <div key={it.address.toBase58()} data-testid="lean-trader-created-row" className="flex items-center justify-between gap-3 min-h-10 border-t border-line px-4 py-2">
            <Link className={`min-w-0 max-w-[60%] shrink-0 truncate rounded-[3px] font-medium text-ink hover:text-act ${ring}`} title={m.nameOf(it)} href={`/trade/${it.address.toBase58()}`}>{m.nameOf(it)}</Link>
            <div className="min-w-0 flex-1"><MarketNotes it={it} /></div>
            <StatusBadge it={it} />
          </div>
        ))}
      </Panel>
    </>
  );
}

export default function LeanTrader() {
  const app = useLeanApp();
  const p = useParams<{ wallet?: string }>();
  const key = parseKey(p?.wallet);
  return (
    <PageShell testid="lean-trader-page" title={key ? <span style={mono} data-testid="lean-trader-address">{shortKey(key.toBase58(), 6)}</span> : "Trader"}
      subtitle={key ? "What this wallet has traded. Everybody can see it." : undefined}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {key ? <Profile wallet={key.toBase58()} /> : (
          <Empty testid="lean-trader-invalid" title="That is not a wallet address"><Link className="underline" href="/leaderboard">See the leaderboard</Link></Empty>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
