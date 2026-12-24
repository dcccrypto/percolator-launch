"use client";

/**
 * Search any token and see, before picking it, whether it can have a market and why not: the server's check is shown in its own words. Also `MintChip`, the
 * one way a mint is shown (short form, copy, explorer): a token's name alone never identifies it.
 */
import { FC, useEffect, useState } from "react";
import { listFeeds, searchTokens, BusyError, flagWords, shortMint, mintExplorerUrl, type TokenResult } from "@/lib/feeds/client";

const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const small = "rounded-sm border border-[var(--border)] px-2 text-[12px]";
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
const age = (h: number | null) => (h === null ? "unknown" : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} d`);

export const TokenPicker: FC<{ onPick: (t: TokenResult) => void }> = ({ onPick }) => {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ q: string; results?: TokenResult[]; error?: string; again?: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const [off, setOff] = useState(false); // this deployment has no price feeds for other tokens (listFeeds answers with no program, and never throws)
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
  if (off) return <p data-testid="token-search-off" className="mb-3 text-[12px] text-[var(--text-muted)]">Markets here run on BTC, SOL and ETH for now. Other tokens are not open yet.</p>;
  return (
    <div data-testid="token-picker" className="mb-3">
      <label className="block text-[13px]">Any token: name, symbol or mint address
        <input data-testid="token-search" className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="BONK" autoComplete="off" />
      </label>
      {res && !res.results && !res.error && <p data-testid="token-searching" className="mt-1 text-[12px] text-[var(--text-muted)]">Searching…</p>}
      {res?.error && res.again && <p data-testid="token-search-busy" role="status" className="mt-1 text-[12px] text-[var(--text-muted)]">Token search is busy. Still searching…</p>}
      {res?.error && !res.again && <p data-testid="token-search-error" role="alert" className="mt-1 text-[12px]">{res.error} <button type="button" className={small} onClick={() => setTries((n) => n + 1)}>Retry</button></p>}
      {res?.results?.length === 0 && <p data-testid="token-none" className="mt-1 text-[12px] text-[var(--text-muted)]">No token found for “{res.q}”.</p>}
      {!!res?.results?.length && (
        <ul data-testid="token-results" className="mt-1 max-h-80 overflow-y-auto rounded-sm border border-[var(--border)]">
          {res.results.map((t) => {
            const ok = t.check.status === "ok";
            return (
              <li key={t.mint} data-testid={`token-result-${t.mint}`} data-status={t.check.status} className="border-b border-[var(--border)] p-2 text-[13px] last:border-b-0">
                <div className="flex flex-wrap items-center gap-2">
                  {t.icon?.startsWith("https://") && <img src={t.icon} alt="" width={20} height={20} referrerPolicy="no-referrer" className="h-5 w-5 rounded-full" />}
                  <span className="font-medium">{t.symbol}</span><span className="text-[var(--text-muted)]">{t.name}</span>
                  <MintChip mint={t.mint} />
                  <button type="button" data-testid={`token-pick-${t.mint}`} className={`${small} ml-auto min-h-8 disabled:opacity-50`} disabled={!ok} onClick={() => pick(t)}>{ok ? "Pick" : "Not available"}</button>
                </div>
                <div className="text-[12px] text-[var(--text-muted)]">
                  Liquidity {money(t.liquidityUsd)} · age {age(t.ageHours)}{t.check.tier === "thin" ? " · thin market" : ""}{t.check.flags.length ? ` · ${flagWords(t.check.flags).join(", ")}` : ""}
                </div>
                {!ok && <ul data-testid={`token-reasons-${t.mint}`} className="text-[12px]">{t.check.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
