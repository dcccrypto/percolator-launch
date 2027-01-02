"use client";

/** the start page's market list on the Lean engine: the busiest tradable markets, as few columns of the market table */
import { useEffect, useState } from "react";
import { useOrderedMarkets } from "../shared";
import { LookNote, RETRYING_TEXT } from "../ui";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { foldSameToken } from "@/lib/engine/addons/views/same-token";
import { ButtonLink, Empty } from "../../kit";
import { MarketTable } from "../markets/MarketTable";
import { OnboardConnected } from "../start/Onboard";
import { TrendingTokens } from "../../addons/TrendingTokens";

/** bars alone for this long at most: after it the wait is also said */
const SAY_AFTER_MS = 2_000;
const ROWS = 8;

/** `onboard`: the start page also says the one step between this wallet and a trade, and under the list what could have a market */
export default function LeanHomeMarkets({ onboard }: { onboard?: boolean }) {
  const m = useOrderedMarkets(true);
  const [waited, setWaited] = useState(false);
  useEffect(() => { const t = setTimeout(() => setWaited(true), SAY_AFTER_MS); return () => clearTimeout(t); }, []);
  // markets you can open on now; with none, the paused ones (labelled) rather than an empty list
  const live = m.ordered.filter((it) => marketGroup(it) === "live");
  const closesOnly = (it: (typeof live)[number]) => isMarketStale(it) || !!openBlockLine(it); // no live price, or a mark far from its token's
  const fresh = live.filter((it) => !closesOnly(it));
  const held = live.filter((it) => closesOnly(it) && it.position); // a paused market you hold a position in stays visible (closes work)
  // a token stands here once, with its deepest market, as in the whole list; a market you hold a position in is never put away
  const top = foldSameToken(fresh.length > 0 ? [...held, ...fresh] : live, (it) => !!it.position, () => "live").slice(0, ROWS).map((t) => t.it);
  return (
    <>
      {onboard ? <OnboardConnected /> : null}
      <div data-testid="lean-home-markets" className="rounded-panel bg-panel">
        <LookNote m={m} />
        {!m.items ? (
          m.error || m.addonsError ? <p data-obs="error" data-testid="lean-home-markets-error" className="px-3 py-6 text-soft">Markets are not reachable right now. They load again on their own.</p>
            : <div data-testid="lean-home-markets-loading">{waited && <p className="px-3 pt-3 text-soft">{RETRYING_TEXT}</p>}<MarketTable brief label="Live markets" lines={undefined} loading={ROWS} /></div>
        ) : top.length === 0 ? (
          <Empty testid="lean-home-markets-empty" mascot title="No market is trading yet." action={<ButtonLink href="/create" kind="act">Launch the first one</ButtonLink>} />
        ) : <MarketTable brief label="Live markets" lines={top.map((it) => ({ it, name: m.nameOf(it) }))} />}
      </div>
      {/* once the list is there: a token that has a market is not offered (F38) */}
      {onboard && m.items ? (
        <TrendingTokens hasMarket={(mint) => m.items!.some((it) => it.mint === mint)} action={(t) => (
          <ButtonLink href={`/create?mint=${t.mint}`} size="s" data-testid={`start-token-${t.mint}`} aria-label={`Launch ${t.symbol}`} className="after:absolute after:inset-0">Launch</ButtonLink>
        )} />
      ) : null}
    </>
  );
}
