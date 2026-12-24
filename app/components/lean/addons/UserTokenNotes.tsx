/** What every list that names a user-token market says beside the name: the token's short mint and flags, and any warning about the market (user-price.ts). */
import { FC } from "react";
import { flagWords, shortMint, type Flag } from "@/lib/feeds/client";
import { marketWarnings } from "@/lib/engine/addons/views/user-price";

export const UserTokenLine: FC<{ mint: string; flags?: readonly Flag[] }> = ({ mint, flags }) => (
  <div data-testid="user-token-line" className="text-[11px] text-[var(--text-dim)]" title={mint}>mint {shortMint(mint)}{flags?.length ? ` · ${flagWords(flags).join(", ")}` : ""}</div>
);

export const MarketWarnings: FC<{ it: Parameters<typeof marketWarnings>[0] }> = ({ it }) => {
  const w = marketWarnings(it);
  return w.length ? <div data-testid="market-warning" className="whitespace-normal text-[11px] text-[var(--warning)]">Warning: {w.join(" · ")}</div> : null;
};

/** both lines, under a market's name */
export const MarketNotes: FC<{ it: Parameters<typeof marketWarnings>[0] & { mint?: string; flags?: readonly Flag[] } }> = ({ it }) => (
  <>{it.mint ? <UserTokenLine mint={it.mint} flags={it.flags} /> : null}<MarketWarnings it={it} /></>
);
/** the same as words after a name, for tables that hold only a string */
export const nameWithNotes = (name: string, it: Parameters<typeof marketWarnings>[0] & { mint?: string; flags?: readonly Flag[] }): string =>
  [name, ...(it.mint ? [`mint ${shortMint(it.mint)}`, ...flagWords(it.flags ?? [])] : []), ...marketWarnings(it)].join(" · ");
