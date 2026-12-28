"use client";

/** the start page's market list on the Lean engine: the busiest tradable markets, as few columns of the market table */
import { useEffect, useState } from "react";
import { useOrderedMarkets } from "../shared";
import { LookNote, RETRYING_TEXT } from "../ui";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { ButtonLink, Empty } from "../../kit";
import { pageGroup } from "../markets/figures";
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
  // markets you can trade on come first. A paused one you hold a position in stays visible under them (closes work); with none to trade, the paused ones (labelled) rather than an empty list
  const live = m.ordered.filter((it) => marketGroup(it) === "live");
  const fresh = live.filter((it) => pageGroup(it) === "live");
  const held = live.filter((it) => pageGroup(it) !== "live" && it.position).slice(0, ROWS);
  const top = fresh.length > 0 ? [...fresh.slice(0, ROWS - held.length), ...held] : live.slice(0, ROWS);
  return (
    <>
      {onboard ? <OnboardConnected /> : null}
      <div data-testid="lean-home-markets">
        <LookNote m={m} />
        {!m.items ? (
          m.error || m.addonsError ? <p data-obs="error" data-testid="lean-home-markets-error" className="px-4 py-6 text-soft">Markets are not reachable right now. They load again on their own.</p>
            : <div data-testid="lean-home-markets-loading">{waited && <p className="px-4 pt-3 text-soft">{RETRYING_TEXT}</p>}<MarketTable brief label="Live markets" lines={undefined} loading={ROWS} /></div>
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
