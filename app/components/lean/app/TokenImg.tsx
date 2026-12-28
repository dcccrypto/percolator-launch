"use client";

/**
 * The token's picture beside its name, from our own server (api/lean/token-icon). While it loads and when there is none: the token's first letter, so nothing moves and nothing
 * looks broken. A hairline goes round it: a black picture has no edge on a dark page. A picture proves nothing about a token: the mint address does, and it stays beside every token that could be taken for another.
 */
import { useState, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";

/** the deployment's own markets name a major, not a token: its picture is that of the usual Solana token of it */
const MAJOR_MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
};
export const mintFor = (it: Partial<Pick<MarketItem, "mint" | "official" | "asset">> | null | undefined): string | null => it?.mint ?? (it?.official && it.asset ? MAJOR_MINTS[it.asset] ?? null : null);

export const TokenImg: FC<{ mint: string | null | undefined; symbol: string | null | undefined; size?: number; className?: string }> = ({ mint, symbol, size = 24, className = "" }) => {
  const [failed, setFailed] = useState<string | null>(null), dim = { width: size, height: size };
  const letter = symbol?.match(/[A-Za-z0-9]/)?.[0]?.toUpperCase() ?? "?";
  return (
    <span aria-hidden="true" data-testid="token-img" data-mint={mint ?? ""} data-letter={letter} className={`relative before:content-[attr(data-letter)] after:absolute after:inset-0 after:rounded-full after:border after:border-line inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--bg-surface)] text-[var(--text-secondary)] ${className}`} style={{ ...dim, fontSize: Math.max(9, Math.round(size * 0.45)) }}>
      {mint && failed !== mint && <img src={`/api/lean/token-icon/${mint}`} alt="" {...dim} loading="lazy" decoding="async" onError={() => setFailed(mint)} className="absolute inset-0 h-full w-full rounded-full object-cover" />}
    </span>
  );
};

/** a market's name with the little address that tells two markets on one ticker apart set small, so the ticker is what is read */
export const MarketName: FC<{ name: string }> = ({ name }) => {
  const i = name.indexOf(" · ");
  return i < 0 ? <>{name}</> : <>{name.slice(0, i)}<span className="ml-1 inline-block whitespace-nowrap text-[0.75em] font-normal text-[var(--text-dim)]">{name.slice(i + 1)}</span></>;
};

/** what two markets on one token differ in: the money behind it and who made it */
export const marketFacts = (it: Partial<Pick<MarketItem, "limitsInput" | "trading" | "creator">>): string => {
  const pool = it.limitsInput?.lpEquity ?? it.trading?.lpEquity, by = it.creator?.toBase58();
  return [pool !== undefined && pool > 0n ? `vault $${(pool / 1_000_000n).toLocaleString("en-US")}` : null, by ? `by ${by.slice(0, 4)}…${by.slice(-4)}` : null].filter(Boolean).join(" · ");
};

/** the token's picture for a market */
export const MarketImg: FC<{ it: Partial<Pick<MarketItem, "mint" | "official" | "asset" | "label">> | null | undefined; size?: number; className?: string }> = ({ it, size, className }) => (
  <TokenImg mint={mintFor(it)} symbol={it?.asset ?? it?.label} size={size} className={className} />
);
