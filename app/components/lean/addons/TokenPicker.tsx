"use client";

/**
 * Search any token and see, before picking it, whether it can have a market and why not: the server's check is shown in its own words. Also `MintChip`, the
 * one way a mint is shown (short form, copy, explorer): a token's name alone never identifies it.
 */
import { FC, useEffect, useState } from "react";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { Button, Icon, IconButton, SearchField, reach, ring } from "@/components/lean/kit";
import { listFeeds, searchTokens, BusyError, flagWords, shortMint, mintExplorerUrl, type TokenResult } from "@/lib/feeds/client";
import { Refusal } from "./Refusal";

const DEBOUNCE_MS = 350;
/** a search the server could not answer (the price service allows about one question a second for everybody) is asked again by itself after these waits; then there is a button */
export const SEARCH_AGAIN_MS = [1_500, 3_000, 6_000, 10_000, 15_000];

export const MintChip: FC<{ mint: string }> = ({ mint }) => {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1 text-label">
      <span data-testid="mint-short" className="fig" title={mint}>{shortMint(mint)}</span>
      <IconButton size="s" icon={copied ? "check" : "copy"} data-testid="mint-copy" title="Copy the address" label={copied ? "Copied" : `Copy the mint ${mint}`} onClick={() => void navigator.clipboard?.writeText(mint).then(() => setCopied(true), () => {})} />
      <a data-testid="mint-explorer" className={`${reach} inline-flex size-7 items-center justify-center rounded-btn text-soft hover:bg-raised hover:text-ink ${ring}`} title="Open in the explorer" aria-label={`Open the mint ${mint} in the explorer`} href={mintExplorerUrl(mint)} target="_blank" rel="noopener noreferrer"><Icon name="out" size={14} /></a>
    </span>
  );
};

const money = (v: number | null) => (v === null ? "could not be read" : `$${Math.round(v).toLocaleString("en-US")}`);
const age = (h: number | null) => (h === null ? "unknown" : h < 48 ? `${Math.floor(h)} hours` : h < 24 * 730 ? `${Math.floor(h / 24)} days` : `${Math.floor(h / 8_760)} years`);

/** the token's picture, from our own server: the address of the picture is whatever its maker wrote, and a visitor's browser must not ask there */
export const TokenIcon: FC<{ token: Pick<TokenResult, "symbol"> & { mint?: string }; size?: number }> = ({ token, size = 28 }) => <TokenImg mint={token.mint} symbol={token.symbol} size={size} />;

/** what decides whether a token is safe to trade with leverage: how deep, how old, how many hold it and how much the largest ones do. `short` = in a list of results: the first three */
export const TokenFactsLine: FC<{ token: TokenResult; short?: boolean; className?: string }> = ({ token: t, short = false, className = "" }) => {
  const facts: { k: string; v: string }[] = [{ k: "Pool", v: money(t.liquidityUsd) }, { k: "Age", v: age(t.ageHours) }];
  if (t.holders) facts.push({ k: "Holders", v: t.holders.toLocaleString("en-US") });
  if (!short && t.topHoldersPct != null) facts.push({ k: "Top 10 hold", v: `${Math.round(t.topHoldersPct)}%` });
  if (!short && t.pools?.length) facts.push({ k: "Price from", v: [...new Set(t.pools)].join(", ") });
  return (
    <p data-testid={`token-facts-${t.mint}`} className={`flex flex-wrap gap-x-4 gap-y-0.5 text-label text-soft ${className}`}>
      {facts.map((f) => <span key={f.k}>{f.k} <span className="fig text-ink">{f.v}</span></span>)}
      {t.check.flags.length ? <span className="text-warn">{flagWords(t.check.flags).join(", ")}</span> : null}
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
    const ask = (n: number) => searchTokens(query).then((results) => {
      if (!alive) return;
      setRes({ q: query, results });
      // some were not judged yet (the pool service's share of this minute was used up): asked again by itself
      const wait = results.some((x) => x.check.later) ? SEARCH_AGAIN_MS[n] : undefined;
      if (wait !== undefined) t = setTimeout(() => void ask(n + 1), wait);
    }, (e) => {
      if (!alive) return;
      const wait = e instanceof BusyError ? SEARCH_AGAIN_MS[n] : undefined;
      setRes({ q: query, error: e instanceof Error ? e.message : String(e), again: wait !== undefined });
      if (wait !== undefined) t = setTimeout(() => void ask(n + 1), wait);
    });
    t = setTimeout(() => { setRes({ q: query }); void ask(0); }, DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [query, tries]);
  const pick = (t: TokenResult) => { setQ(""); setRes(null); onPick(t); };
  // a whole mint address names one token: when it can have a market, or is not checked yet (the quote does that), there is nothing left to choose
  const only = res?.results?.length === 1 && res.q === query && res.results[0]!.mint === query && (res.results[0]!.check.status === "ok" || res.results[0]!.check.later) ? res.results[0]! : null;
  useEffect(() => { if (only) pick(only); }, [only]); // eslint-disable-line react-hooks/exhaustive-deps
  if (off) return <p data-testid="token-search-off" className="text-soft">Launching a market is not open on this network yet.</p>;
  return (
    <div data-testid="token-picker">
      <SearchField testid="token-search" label="Token name, symbol or mint address" placeholder="Mainnet token name or address" value={q} onChange={setQ} className="!h-11" />
      {res && !res.results && !res.error && <p data-testid="token-searching" role="status" className="mt-2 text-soft">Searching…</p>}
      {res?.error && res.again && <p data-testid="token-search-busy" role="status" className="mt-2 text-soft">Token search is busy. Still searching…</p>}
      {res?.error && !res.again && <p data-testid="token-search-error" role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-warn">{res.error} <Button onClick={() => setTries((n) => n + 1)}>Retry</Button></p>}
      {res?.results?.length === 0 && <p data-testid="token-none" className="mt-2 text-soft">No token found for “{res.q}”.</p>}
      {res?.results && res.q === query && !res.results.some((t) => t.check.status === "ok" || t.check.later) && <p data-testid="token-none-yet" className="mt-2 text-soft">No token yet? This site does not make one: a market needs a token that already trades on Solana Mainnet.</p>}
      {!!res?.results?.length && (
        <ul data-testid="token-results" className="mt-2 max-h-[30rem] overflow-y-auto rounded-panel border border-line">
          {res.results.map((t) => {
            const ok = t.check.status === "ok", later = !!t.check.later;
            return (
              <li key={t.mint} data-testid={`token-result-${t.mint}`} data-status={t.check.status} className="flex flex-wrap items-start gap-3 border-b border-line p-3 last:border-b-0 sm:flex-nowrap">
                <TokenIcon token={t} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="max-w-full truncate text-lead font-semibold text-ink" title={t.symbol}>{t.symbol || "No name"}</span><span className="truncate text-soft">{t.name}</span><MintChip mint={t.mint} /></div>
                  <TokenFactsLine token={t} short className="mt-1" />
                  {/* one sentence: the reason that matters most comes first (rules.ts) */}
                  {ok ? null : later ? <p data-testid={`token-reasons-${t.mint}`} className="mt-1 text-soft">{t.check.reasons[0]}</p> : <Refusal testid={`token-reasons-${t.mint}`} className="mt-1" first reasons={t.check.reasons} again={() => setTries((n) => n + 1)} />}
                </div>
                <Button kind={ok ? "act" : "plain"} data-testid={`token-pick-${t.mint}`} className={ok || later ? "max-sm:w-full" : "!hidden" /* the reason says it */} disabled={!ok && !later} onClick={() => pick(t)}>{ok || later ? "Pick" : "Not possible"}</Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
