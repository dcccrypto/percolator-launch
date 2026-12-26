"use client";

/** The strip above the chart: market selector (price, 24 h change, open interest per market), the price, the few figures that matter, and the rest behind "More". */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { formatMarkPrice } from "@/lib/format";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { useTokenDay } from "@/hooks/lean/useTokenDay";
import { LivePx } from "./LiveMark";
import { OfficialMark, StatusBadge, fundingText, maxLevText, openInterestNotional, openInterestSides, volumeText } from "../shared";
import { Change } from "./Change";
import { MarketImg, MarketName, marketFacts } from "../TokenImg";
import { mono, usd } from "../ui";
import { AddressLine, ring } from "../kit";
import { MintChip } from "../../addons/TokenPicker";
import { livePxText, tokenPxText, tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { useLivePrice } from "@/hooks/lean/addons/useLivePrice";
import { useStoppedFor } from "@/hooks/lean/addons/useStoppedFor";

const Fact: FC<{ label: string; hint?: string; testid?: string; color?: string; /** among the first on a phone, where the strip scrolls sideways */ first?: boolean; children: ReactNode }> = ({ label, hint, testid, color, first, children }) => (
  <div className={`shrink-0 ${first ? "order-first md:order-none" : ""}`} title={hint}>
    <div className="text-[11px] text-[var(--text-secondary)]">{label}</div>
    <div data-testid={testid} className="text-[13px] tabular-nums text-[var(--text)]" style={{ ...mono, ...(color ? { color } : {}) }}>{children}</div>
  </div>
);

export const MarketSelect: FC<{ it: MarketItem; list: MarketItem[]; nameOf: (it: MarketItem) => string }> = ({ it, list, nameOf }) => {
  const router = useRouter();
  const { forMarket } = useIndexStats();
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    search.current?.focus({ preventScroll: true });
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const q = find.trim().toLowerCase();
  const rows = q ? list.filter((x) => nameOf(x).toLowerCase().includes(q) || x.address.toBase58().toLowerCase().startsWith(q)) : list;
  return (
    <div ref={box} className="relative" data-testid="lean-market-select" data-value={it.address.toBase58()}>
      <button ref={button} type="button" data-testid="lean-market-select-open" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-sm px-1 py-1 text-[15px] font-bold text-[var(--text)] transition-colors hover:bg-[var(--bg-elevated)]" style={mono}>
        <MarketImg it={it} size={24} />
        <span className="max-w-[34vw] truncate md:max-w-[260px]"><MarketName name={nameOf(it)} /></span>
        <span aria-hidden="true" className={`text-[9px] text-[var(--text-secondary)] transition-transform duration-150 ${open ? "rotate-180" : ""}`}>▼</span>
      </button>
      <div hidden={!open} role="dialog" aria-label="Markets" className="absolute left-0 top-full z-50 mt-1 w-[min(92vw,440px)] border border-[var(--border)] bg-[var(--bg-elevated)] shadow-xl">
        <div className="border-b border-[var(--border)] p-2">
          <input ref={search} data-testid="lean-market-search" aria-label="Search markets" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search markets"
            className="min-h-9 w-full border border-[var(--border)] bg-[var(--bg)] px-2 text-[12px] text-[var(--text)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]" />
        </div>
        <div className="grid grid-cols-[minmax(0,1.6fr)_1fr_0.8fr_0.9fr] gap-2 px-3 py-1.5 text-[9px] uppercase tracking-[0.12em] text-[var(--text-dim)]"><span>Market</span><span className="text-right">Price</span><span className="text-right">24h</span><span className="text-right">OI</span></div>
        <ul className="max-h-80 overflow-y-auto pb-1">
          {rows.map((x) => {
            const k = x.address.toBase58(), cur = k === it.address.toBase58(), oi = openInterestNotional(x);
            const note = marketGroup(x) !== "live" ? "(not trading)" : openBlockLine(x) ? "(closes only)" : "";
            return (
              <li key={k}>
                <button type="button" data-testid="lean-market-option" data-value={k} aria-current={cur || undefined} onClick={() => { setOpen(false); if (!cur) router.push(`/trade/${k}`); }}
                  className={`grid w-full grid-cols-[minmax(0,1.6fr)_1fr_0.8fr_0.9fr] items-center gap-2 px-3 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-surface)] ${cur ? "bg-[var(--accent)]/[0.06]" : ""}`} style={mono}>
                  <span className="flex min-w-0 items-center gap-2">
                    <MarketImg it={x} size={20} />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-[var(--text)]"><MarketName name={nameOf(x)} />{x.official && <OfficialMark />} {note && <span className="font-normal text-[var(--text-dim)]">{note}</span>}</span>
                      {x.asset && list.filter((y) => y.asset === x.asset).length > 1 ? <span data-testid="lean-market-option-facts" className="block text-[10px] leading-tight text-[var(--text-dim)]">{marketFacts(x)}</span> : null}
                    </span>
                  </span>
                  <span className="text-right tabular-nums text-[var(--text)]"><LivePx it={x} active={open} /></span>
                  <span className="text-right"><Change pct={forMarket(x)?.change24h} /></span>
                  <span className="text-right tabular-nums text-[var(--text-secondary)]">{oi === null ? "–" : usd(oi, 0)}</span>
                </button>
              </li>
            );
          })}
          {rows.length === 0 && <li className="px-3 py-3 text-[12px] text-[var(--text-secondary)]">No market matches.</li>}
        </ul>
        <Link href="/markets" className="block border-t border-[var(--border)] px-3 py-2 text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] hover:text-[var(--accent-text)]">All markets</Link>
      </div>
    </div>
  );
};

/** what few need: shut until it is asked for, the figures are in the page also while shut */
const MoreFacts: FC<{ children: ReactNode }> = ({ children }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, esc = (e: KeyboardEvent) => { if (e.key !== "Escape") return; setOpen(false); if (box.current?.contains(document.activeElement)) button.current?.focus(); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={box} className="relative shrink-0">
      <button ref={button} type="button" data-testid="lean-market-more" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`flex min-h-8 items-center gap-1 rounded-sm px-2 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text)] pointer-coarse:min-h-10 ${ring}`}>
        More <span aria-hidden="true" className={`text-[9px] ${open ? "rotate-180" : ""}`}>▼</span>
      </button>
      <div hidden={!open} data-testid="lean-market-more-panel" className="absolute right-0 top-full z-50 mt-1 w-[min(86vw,300px)] rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-3 shadow-xl xl:left-0 xl:right-auto">
        {children}
      </div>
    </div>
  );
};

export const MarketBar: FC<{ it: MarketItem; list: MarketItem[]; nameOf: (it: MarketItem) => string }> = ({ it, list, nameOf }) => {
  const { forMarket, volumeOf } = useIndexStats(), day = useTokenDay(it), s = it.mint ? day ?? forMarket(it) : forMarket(it);
  // the price its feed agrees on now, not the end of a bar that is up to 15 minutes old
  const per = tokensPer(it), now = it.mint ? (it.tokenPrice?.price ? tokenUsd(it.tokenPrice.price, per) : undefined) : s?.last;
  const live = useLivePrice(it), since = useStoppedFor(live.state === "stopped"), on = live.state === "live";
  const oi = openInterestSides(it), f = it.funding.kind === "relay" ? it.funding.rateE6 : 0n;
  const index = it.mint ? "Price in the token's own pools" : "Index price on public exchanges";
  // on a phone it scrolls away: held there it took a third of the screen, and the buy button went under the bottom bar
  return (
    <div data-testid="lean-market-header" className="md:sticky top-14 z-30 flex flex-col gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-4 py-2 lg:px-6 xl:flex-row xl:items-center xl:gap-5 xl:py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:gap-x-5 xl:shrink-0 xl:flex-nowrap">
        <MarketSelect it={it} list={list} nameOf={nameOf} />
        <span className="flex flex-col leading-tight">
          <span data-testid="lean-mark" data-live={live.state} title={on ? "The price now, from the price servers: orders fill from it" : "Mark price: what positions are valued at"} className="text-base font-bold tabular-nums text-[var(--text)] md:text-2xl" style={mono}>{livePxText(live.px, per)}</span>
          {on ? <span data-testid="lean-live" className="flex items-center gap-1 text-[10px] text-[var(--text-dim)]"><i aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--long)]" />live</span>
            : live.state === "stopped" ? <span data-testid="lean-live-stopped" role="status" className="text-[10px] text-[var(--warning)]">Live price stopped{since >= 5 ? ` ${since}s ago` : ""}. This is the price on chain.</span> : null}
        </span>
        <span title={index}><Change pill pct={s?.change24h} /></span>
        {marketGroup(it) !== "live" || it.halted || openBlockLine(it) ? <span className="ml-auto shrink-0 xl:hidden"><StatusBadge it={it} /></span> : null}
        <span className={marketGroup(it) !== "live" || it.halted || openBlockLine(it) ? "xl:ml-auto" : "ml-auto"}>
          <MoreFacts>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2">
              <Fact label="24h high" hint={index}>{s?.high24h ? formatMarkPrice(s.high24h) : "–"}</Fact>
              <Fact label="24h low" hint={index}>{s?.low24h ? formatMarkPrice(s.low24h) : "–"}</Fact>
              {it.mint ? <Fact label="24h DEX volume" testid="lean-token-volume" hint="Traded in the token's own pool in the last 24 hours, not on this market">{volumeText(day?.volume24h ?? null)}</Fact> : null}
              <Fact label="Max leverage" hint="Grows with the liquidity behind this market">{maxLevText(it)}</Fact>
            </div>
            <div className="mt-3 flex flex-col gap-1 border-t border-[var(--border)] pt-2 text-[12px] text-[var(--text-secondary)]">
              {it.mint ? <div data-testid="lean-token-line" className="flex flex-wrap items-center gap-2">token <MintChip mint={it.mint} /></div> : null}
              <AddressLine address={it.address.toBase58()} />
            </div>
          </MoreFacts>
        </span>
      </div>
      {/* phone and wide screens: one line that scrolls (also by keyboard); between them it wraps, so nothing is cut */}
      <div tabIndex={0} role="group" aria-label="Market figures" className="flex min-w-0 items-center gap-x-6 gap-y-2 overflow-x-auto whitespace-nowrap md:flex-wrap xl:flex-nowrap">
        {live.state === "none" ? null : <Fact first label="On chain" testid="lean-chain-mark" hint="The price the chain holds for this market. It follows the live price in steps, and liquidations are decided on it">{tokenPxText(it.markPrice, per)}</Fact>}
        {/* a token's live price comes from these same pools: the figure would stand here twice */}
        {it.mint && on ? null : <Fact label="Index" testid="lean-index" hint={index}>{now ? formatMarkPrice(now) : "–"}</Fact>}
        {it.mint && volumeOf(it) === null ? null : <Fact label="24h volume" testid="lean-volume" hint="Traded on this market in the last 24 hours">{volumeText(volumeOf(it))}</Fact>}
        <Fact first label="Funding 1h / 8h" testid="lean-funding" hint="Paid continuously. Positive: longs pay shorts" color={f > 0n ? "var(--short)" : f < 0n ? "var(--long)" : undefined}>{fundingText(it, 1)} / {fundingText(it)}</Fact>
        <Fact first label="Open interest long / short" testid="lean-oi" hint="What traders hold long / short, in USDC. The market's liquidity takes the other side of the difference">{oi === null ? "–" : <><span className="text-[var(--long)]">{usd(oi.long, 0)}</span> / <span className="text-[var(--short)]">{usd(oi.short, 0)}</span></>}</Fact>
      </div>
      <span className="ml-auto hidden shrink-0 xl:block"><StatusBadge it={it} /></span>
    </div>
  );
};
