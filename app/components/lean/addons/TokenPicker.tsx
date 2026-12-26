"use client";

/**
 * Search any token and see, before picking it, whether it can have a market and why not: the server's check is shown in its own words. Also `MintChip`, the
 * one way a mint is shown (short form, copy, explorer): a token's name alone never identifies it.
 */
import { FC, useEffect, useState } from "react";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { listFeeds, searchTokens, BusyError, flagWords, shortMint, mintExplorerUrl, type TokenResult } from "@/lib/feeds/client";

const input = "min-h-16 w-full rounded-[4px] border border-[var(--border-hover)] bg-[var(--bg-elevated)] pl-14 pr-4 text-[18px] text-[var(--text)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]";
const small = "rounded-[2px] border border-[var(--border)] px-2 text-[12px]";
const DEBOUNCE_MS = 350;
/** a search the server could not answer (the price service allows about one question a second for everybody) is asked again by itself after these waits; then there is a button */
export const SEARCH_AGAIN_MS = [1_500, 3_000, 6_000, 10_000, 15_000];

/** 40 px to press, a small picture to see */
const icon = "-my-1 inline-flex h-10 w-9 items-center justify-center rounded-[2px] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent-text)] focus-visible:outline-2 focus-visible:outline-[var(--accent-text)]";
const Glyph: FC<{ d: string }> = ({ d }) => <svg aria-hidden="true" width={15} height={15} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;

export const MintChip: FC<{ mint: string }> = ({ mint }) => {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center text-[12px]">
      <span data-testid="mint-short" className="font-mono" title={mint}>{shortMint(mint)}</span>
      <button type="button" data-testid="mint-copy" className={`${icon} ${copied ? "text-[var(--long)]" : ""}`} title="Copy the address" aria-label={copied ? "Copied" : `Copy the mint ${mint}`} onClick={() => void navigator.clipboard?.writeText(mint).then(() => setCopied(true), () => {})}><Glyph d={copied ? "m3 8.5 3 3 7-7" : "M6 6h7v7H6zM3 10V3h7"} /></button>
      <a data-testid="mint-explorer" className={icon} title="Open in the explorer" aria-label={`Open the mint ${mint} in the explorer`} href={mintExplorerUrl(mint)} target="_blank" rel="noopener noreferrer"><Glyph d="M6 4h6v6M12 4 4 12" /></a>
    </span>
  );
};

const money = (v: number | null) => (v === null ? "unknown" : `$${Math.round(v).toLocaleString("en-US")}`);
const age = (h: number | null) => (h === null ? "unknown" : h < 48 ? `${Math.floor(h)} hours` : h < 24 * 730 ? `${Math.floor(h / 24)} days` : `${Math.floor(h / 8_760)} years`);

/** the token's picture, from our own server: the address of the picture is whatever its maker wrote, and a visitor's browser must not ask there */
export const TokenIcon: FC<{ token: Pick<TokenResult, "symbol"> & { mint?: string }; size?: number }> = ({ token, size = 28 }) => <TokenImg mint={token.mint} symbol={token.symbol} size={size} />;

/** what decides whether a token is safe to trade with leverage: how deep, how old, how many hold it and how much the largest ones do */
export const TokenFactsLine: FC<{ token: TokenResult; className?: string }> = ({ token: t, className = "" }) => {
  const facts: { k: string; v: string }[] = [{ k: "Pool depth", v: money(t.liquidityUsd) }, { k: "Age", v: age(t.ageHours) }];
  if (t.holders) facts.push({ k: "Holders", v: t.holders.toLocaleString("en-US") });
  if (t.topHoldersPct != null) facts.push({ k: "Top 10 hold", v: `${Math.round(t.topHoldersPct)}%` });
  if (t.pools?.length) facts.push({ k: "Price from", v: [...new Set(t.pools)].join(", ") });
  return (
    <p data-testid={`token-facts-${t.mint}`} className={`flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-[var(--text-secondary)] ${className}`}>
      {facts.map((f) => <span key={f.k}>{f.k} <span className="tabular-nums text-[var(--text)]">{f.v}</span></span>)}
      {t.check.flags.length ? <span className="text-[var(--warning)]">{flagWords(t.check.flags).join(", ")}</span> : null}
    </p>
  );
};

export const TokenPicker: FC<{ onPick: (t: TokenResult) => void; /** searched for at once: a mint from the address bar */ initial?: string }> = ({ onPick, initial = "" }) => {
  const [q, setQ] = useState(initial);
  const [res, setRes] = useState<{ q: string; results?: TokenResult[]; error?: string; again?: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const [off, setOff] = useState(false); // this deployment has no price feeds for tokens (listFeeds answers with no program, and never throws)
  useEffect(() => { let alive = true; void listFeeds().then((l) => { if (alive) setOff(l?.program === ""); }); return () => { alive = false; }; }, []);
  const query = q.trim();
  useEffect(() => {
    if (query.length < 2) { setRes(null); return; }
    let alive = true; // a late answer to an older query is dropped
    let t: ReturnType<typeof setTimeout>;
    const ask = (n: number) => searchTokens(query).then((results) => { if (alive) setRes({ q: query, results }); }, (e) => {
      if (!alive) return;
      const wait = e instanceof BusyError ? SEARCH_AGAIN_MS[n] : undefined;
      setRes({ q: query, error: e instanceof Error ? e.message : String(e), again: wait !== undefined });
      if (wait !== undefined) t = setTimeout(() => void ask(n + 1), wait);
    });
    t = setTimeout(() => { setRes({ q: query }); void ask(0); }, DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [query, tries]);
  const pick = (t: TokenResult) => { setQ(""); setRes(null); onPick(t); };
  // a whole mint address names one token: when it can have a market there is nothing left to choose
  const only = res?.results?.length === 1 && res.q === query && res.results[0]!.mint === query && res.results[0]!.check.status === "ok" ? res.results[0]! : null;
  useEffect(() => { if (only) pick(only); }, [only]); // eslint-disable-line react-hooks/exhaustive-deps
  if (off) return <p data-testid="token-search-off" className="text-[13px] text-[var(--text-secondary)]">Launching a market is not open on this network yet.</p>;
  return (
    <div data-testid="token-picker">
      <label className="relative block">
        <span className="sr-only">Token name, symbol or mint address</span>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="pointer-events-none absolute left-5 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--accent-text)]"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
        <input data-testid="token-search" type="text" className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Token name or address" autoComplete="off" spellCheck={false} />
      </label>
      {res && !res.results && !res.error && <p data-testid="token-searching" role="status" className="mt-2 text-[12px] text-[var(--text-secondary)]">Searching…</p>}
      {res?.error && res.again && <p data-testid="token-search-busy" role="status" className="mt-2 text-[12px] text-[var(--text-secondary)]">Token search is busy. Still searching…</p>}
      {res?.error && !res.again && <p data-testid="token-search-error" role="alert" className="mt-2 text-[12px]">{res.error} <button type="button" className={small} onClick={() => setTries((n) => n + 1)}>Retry</button></p>}
      {res?.results?.length === 0 && <p data-testid="token-none" className="mt-2 text-[12px] text-[var(--text-secondary)]">No token found for “{res.q}”.</p>}
      {!!res?.results?.length && (
        <ul data-testid="token-results" className="mt-2 max-h-[30rem] overflow-y-auto rounded-[4px] border border-[var(--border-hover)] bg-[var(--panel-bg)]">
          {res.results.map((t) => {
            const ok = t.check.status === "ok";
            return (
              <li key={t.mint} data-testid={`token-result-${t.mint}`} data-status={t.check.status} className="flex flex-wrap items-start gap-3 border-b border-[var(--border)] p-4 text-[13px] last:border-b-0 sm:flex-nowrap">
                <TokenIcon token={t} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-[15px] font-semibold text-[var(--text)]">{t.symbol || "No name"}</span><span className="truncate text-[var(--text-secondary)]">{t.name}</span><MintChip mint={t.mint} /></div>
                  <TokenFactsLine token={t} className="mt-1" />
                  {/* one sentence: the reason that matters most comes first (rules.ts) */}
                  {!ok && <p data-testid={`token-reasons-${t.mint}`} className="mt-1 text-[13px] text-[var(--warning)]" title={t.check.reasons.join(" ")}>{t.check.reasons[0]}</p>}
                </div>
                <button type="button" data-testid={`token-pick-${t.mint}`} className={`${small} min-h-10 shrink-0 px-4 disabled:opacity-50 max-sm:w-full ${ok ? "!border-transparent bg-[var(--btn-primary-bg)] font-semibold text-[var(--btn-primary-text)]" : "max-sm:hidden"}`} disabled={!ok} onClick={() => pick(t)}>{ok ? "Pick" : "Not possible"}</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
