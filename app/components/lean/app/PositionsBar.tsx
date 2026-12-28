"use client";

/** The open positions of the wallet in one line under the header: the market, the side, the profit, its health. One press goes to the market. The figures are the rows' of the portfolio. */
import { useEffect, useRef, type FC } from "react";
import { Link } from "@/components/lean/kit/link";
import { MarketImg, moneyText, ringIn } from "../kit";
import { setHeld } from "../shell/held";
import { useSiteOnly } from "../shell/TopBar";
import { useLeanApp } from "./LeanAppProvider";
import { beforeFunding, cents, dangerOf, pnlText, pnlTone } from "./PositionCells";
import { useNamed } from "./pages/portfolio/names";
import { usePositions, walletUnread, type PositionRow } from "./shared";

const riskOf = (r: PositionRow): number => { const d = dangerOf(r); return d ? (d.bad ? 0 : 1) : !r.health || r.health.status === "unknown" ? 2 : 3; };
/** what needs the owner first, then the largest. The places are given when positions come or go, never by a price: a chip must not move away under a finger */
export function useOrder(rows: readonly PositionRow[] | undefined): PositionRow[] {
  const was = useRef<{ of: string; keys: string[] }>({ of: "", keys: [] }), of = (rows ?? []).map((r) => r.key).sort().join();
  if (was.current.of !== of) was.current = { of, keys: [...(rows ?? [])].sort((a, b) => riskOf(a) - riskOf(b) || (b.notional > a.notional ? 1 : b.notional < a.notional ? -1 : 0)).map((r) => r.key) };
  return was.current.keys.flatMap((k) => rows?.find((r) => r.key === k) ?? []);
}

const Chip: FC<{ r: PositionRow; name: string }> = ({ r, name }) => {
  const v = r.since?.pnl ?? r.pnl, h = r.health, d = dangerOf(r);
  return (
    <Link href={`/trade/${r.key}`} data-testid="positions-bar-chip" data-market={r.key} data-side={r.side} data-health={h?.status ?? "none"} className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-panel px-2 transition-colors duration-[120ms] hover:bg-raised ${ringIn}`}>
      {r.item ? <MarketImg it={r.item} size={16} /> : null}<span className="max-w-[120px] truncate font-semibold">{name}</span>
      <span className={r.side === "long" ? "text-long" : "text-short"}>{r.side === "long" ? "Long" : "Short"}</span>
      <span data-testid="positions-bar-profit" className="fig text-cell" style={{ color: v === null ? undefined : pnlTone(v) }}>{v === null ? "–" : `${cents(v) > 0n ? "+" : ""}${pnlText(v)}`}</span>
      {d ? <span className={`flex items-center gap-1 text-label ${d.bad ? "text-short" : "text-warn"}`}><span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{d.word}</span> : null}
    </Link>
  );
};

export default function PositionsBar() {
  const app = useLeanApp(), p = usePositions(), named = useNamed(app.addons.ctx, p.markets.items, []), rows = useOrder(p.rows), site = useSiteOnly();
  // none: only when all of the wallet has been read. A read that is short of a market keeps the room it had
  const unread = walletUnread(p.markets.items, p.account.wallet?.toBase58()), some = rows.length > 0 && !site, none = site || (!!p.rows && !p.rows.length && !unread);
  useEffect(() => { if (some) setHeld(true); else if (none) setHeld(false); }, [some, none]);
  if (!some) return none ? null : <div data-testid="positions-bar-waits" aria-hidden="true" className="flex h-8 items-center px-3"><i className="h-3 w-40 animate-pulse rounded-[3px] bg-line motion-reduce:animate-none" /></div>;
  // of a part there is no sum, like in the portfolio: the one that is missing may be the loss
  const all = unread || rows.some((r) => !r.since) ? null : rows.reduce((s, r) => s + r.since!.pnl, 0n);
  // said once for all of them
  const before = rows.some(beforeFunding);
  return (
    <nav data-testid="positions-bar" aria-label="Your open positions" className="flex h-8 items-center gap-1 px-1 max-md:px-1.5">
      <Link href="/portfolio#positions" data-testid="positions-bar-all" className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-panel px-2 text-soft hover:text-ink ${rows.length === 1 ? "max-md:hidden" : ""} ${ringIn}`}><span className="max-md:hidden">{rows.length === 1 && !unread ? "Your position" : "Your positions"}</span>{rows.length > 1 || unread ? <><span className="fig font-semibold text-ink">{rows.length}</span>{all !== null ? <span className="fig text-cell max-md:hidden">{moneyText(all, { signed: true })}</span> : null}</> : null}</Link>
      {unread ? <span data-testid="positions-bar-unread" className="shrink-0 whitespace-nowrap px-1 text-label text-warn">Some could not be read</span> : null}
      {/* beside the sum, before what scrolls: on a phone two short lines */}
      {before ? <span data-testid="positions-bar-before-funding" className="shrink-0 px-1 text-label text-soft max-md:w-min max-md:leading-[12px] md:whitespace-nowrap"><span className="max-md:sr-only">Profit </span>before funding</span> : null}
      <span aria-hidden="true" className={`h-4 w-px shrink-0 bg-line ${rows.length === 1 ? "max-md:hidden" : ""}`} />
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] [scrollbar-width:none]">{rows.map((r) => <Chip key={r.key} r={r} name={r.item ? named(r.key).name : r.name} />)}<span aria-hidden="true" className="w-4 shrink-0" /></div>
    </nav>
  );
}
