"use client";

/**
 * Search any token and see, before picking it, whether it can have a market and why not: the server's check is shown in its own words. Also `MintChip`, the
 * one way a mint is shown (short form, copy, explorer): a token's name alone never identifies it.
 */
import { FC, useEffect, useState } from "react";
import { listFeeds, searchTokens, BusyError, flagWords, shortMint, mintExplorerUrl, type TokenResult } from "@/lib/feeds/client";

const input = "mt-1.5 min-h-11 w-full rounded-[2px] border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[14px] text-[var(--text)] focus:border-[var(--accent)]/50 focus:outline-none";
const small = "rounded-[2px] border border-[var(--border)] px-2 text-[12px]";
const DEBOUNCE_MS = 350;
/** a search the server could not answer (the price service allows about one question a second for everybody) is asked again by itself after these waits; then there is a button */
export const SEARCH_AGAIN_MS = [1_500, 3_000, 6_000, 10_000, 15_000];

export const MintChip: FC<{ mint: string }> = ({ mint }) => {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px]">
      <span data-testid="mint-short" className="font-mono" title={mint}>{shortMint(mint)}</span>
      <button type="button" data-testid="mint-copy" className={small} aria-label={`Copy the mint ${mint}`} onClick={() => void navigator.clipboard?.writeText(mint).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy"}</button>
      <a data-testid="mint-explorer" className="underline" href={mintExplorerUrl(mint)} target="_blank" rel="noopener noreferrer">Explorer</a>
    </span>
  );
};

const money = (v: number | null) => (v === null ? "unknown" : `$${Math.round(v).toLocaleString("en-US")}`);
const age = (h: number | null) => (h === null ? "unknown" : h < 48 ? `${Math.floor(h)} hours` : h < 24 * 730 ? `${Math.floor(h / 24)} days` : `${Math.floor(h / 8_760)} years`);

/** the token's own picture, or its first letter: a picture that does not load is not shown as a broken one */
export const TokenIcon: FC<{ token: Pick<TokenResult, "icon" | "symbol">; size?: number }> = ({ token, size = 28 }) => {
  const [bad, setBad] = useState(false), src = token.icon?.startsWith("https://") && !bad ? token.icon : null, dim = { width: size, height: size };
  return src
    ? <img src={src} alt="" {...dim} referrerPolicy="no-referrer" loading="lazy" onError={() => setBad(true)} className="shrink-0 rounded-full bg-[var(--bg-surface)] object-cover" style={dim} />
    : <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[12px] font-medium uppercase text-[var(--text-secondary)]" style={dim}>{token.symbol.match(/[A-Za-z0-9]/)?.[0] ?? "?"}</span>;
};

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
      <label className="block text-[13px] text-[var(--text)]">Name, symbol or mint address
        <input data-testid="token-search" className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Paste a mint for an exact match" autoComplete="off" spellCheck={false} />
      </label>
      {res && !res.results && !res.error && <p data-testid="token-searching" role="status" className="mt-2 text-[12px] text-[var(--text-secondary)]">Searching…</p>}
      {res?.error && res.again && <p data-testid="token-search-busy" role="status" className="mt-2 text-[12px] text-[var(--text-secondary)]">Token search is busy. Still searching…</p>}
      {res?.error && !res.again && <p data-testid="token-search-error" role="alert" className="mt-2 text-[12px]">{res.error} <button type="button" className={small} onClick={() => setTries((n) => n + 1)}>Retry</button></p>}
      {res?.results?.length === 0 && <p data-testid="token-none" className="mt-2 text-[12px] text-[var(--text-secondary)]">No token found for “{res.q}”.</p>}
      {!!res?.results?.length && (
        <ul data-testid="token-results" className="mt-2 max-h-[26rem] overflow-y-auto rounded-[2px] border border-[var(--border)]">
          {res.results.map((t) => {
            const ok = t.check.status === "ok";
            return (
              <li key={t.mint} data-testid={`token-result-${t.mint}`} data-status={t.check.status} className="flex items-start gap-3 border-b border-[var(--border)] p-3 text-[13px] last:border-b-0">
                <TokenIcon token={t} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="font-medium text-[var(--text)]">{t.symbol || "No name"}</span><span className="truncate text-[var(--text-secondary)]">{t.name}</span><MintChip mint={t.mint} /></div>
                  <TokenFactsLine token={t} className="mt-1" />
                  {/* one sentence: the reason that matters most comes first (rules.ts) */}
                  {!ok && <p data-testid={`token-reasons-${t.mint}`} className="mt-1 text-[12px] text-[var(--warning)]" title={t.check.reasons.join(" ")}>{t.check.reasons[0]}</p>}
                </div>
                <button type="button" data-testid={`token-pick-${t.mint}`} className={`${small} min-h-10 shrink-0 px-4 disabled:opacity-50 ${ok ? "border-[var(--accent)]/50 text-[var(--accent)]" : ""}`} disabled={!ok} onClick={() => pick(t)}>{ok ? "Pick" : "Not possible"}</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
