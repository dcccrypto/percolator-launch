"use client";

/**
 * /portfolio on the Lean engine: everything a person owns on one page, without tabs: the whole sum and where it lies, the open positions with their close button, the markets they run, and
 * what they did last. A block with nothing in it takes one line or none. The older addresses (/portfolio?tab=..., #positions, /my-markets, /dashboard) lead to the part they meant.
 */
import { useEffect, useRef, useSyncExternalStore, type FC } from "react";
import Link from "next/link";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { usePortfolio, type Portfolio } from "@/hooks/lean/addons/usePortfolio";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { closedMarketsOf } from "@/lib/engine/addons/views/read";
import { useLeanAccount, useLeanAppFaucet } from "../LeanAppProvider";
import { AccountPanel, isCreator, isLpAuth } from "../shared";
import { ConnectPrompt, DeploymentGate, Notice, PageShell } from "../ui";
import LeanHomeMarkets from "./LeanHomeMarkets";
import LeanMyMarkets from "./LeanMyMarkets";
import { History } from "./portfolio/History";
import { useNamed } from "./portfolio/names";
import { Positions } from "./portfolio/Positions";
import { Summary } from "./portfolio/Summary";
import { WalletBlock } from "./LeanWallet";

/** below this the faucet is offered next to the wallet's money */
const LITTLE = 10_000_000n;

/** brings the part that the address asks for into view: at once, and again when what stands above it has loaded, unless the reader has moved meanwhile */
function useSection(ready: boolean) {
  const moved = useRef(false);
  useEffect(() => { const on = () => { moved.current = true; }; const kinds = ["wheel", "touchmove", "keydown", "pointerdown"]; for (const k of kinds) window.addEventListener(k, on, { passive: true }); return () => { for (const k of kinds) window.removeEventListener(k, on); }; }, []);
  useEffect(() => {
    if (moved.current) return;
    const at = new URLSearchParams(window.location.search).get("tab") ?? window.location.hash.slice(1);
    if (at === "positions" || at === "history" || at === "markets" || at === "wallet") document.getElementById(at)?.scrollIntoView?.({ block: "start" });
  }, [ready]);
}

/** from here History stands beside the positions */
const WIDE = "(min-width: 1280px)";
const onWide = (changed: () => void) => { const m = window.matchMedia?.(WIDE); m?.addEventListener("change", changed); return () => m?.removeEventListener("change", changed); };
const useWide = () => useSyncExternalStore(onWide, () => !!window.matchMedia?.(WIDE).matches, () => false);

const Body: FC<{ p: Portfolio; wallet: string }> = ({ p, wallet }) => {
  const a = p.account, items = p.positions.markets.items, w = a.wallet!, faucet = useLeanAppFaucet();
  const trades = useIndexerTrades({ trader: wallet, limit: 50 }), gone = closedMarketsOf(items).filter((c) => c.creator?.equals(w) || c.lpAuth?.equals(w));
  const named = useNamed(p.app.addons.ctx, items, [
    ...(p.left.data?.left ?? []).map((x) => x.pool.market.toBase58()), ...(p.pools.data?.rows ?? []).map((x) => x.market.toBase58()), ...(p.buffers.data?.rows ?? []).map((x) => x.pool.market.toBase58()),
    ...gone.map((c) => c.market.toBase58()), ...(trades.rows ?? []).map((t) => t.slab_address),
  ]);
  const wide = useWide();
  useSection(!!items && !!p.positions.rows && (!!trades.rows || !trades.enabled || !!trades.error));
  // an account of its own for all markets: only deployments from before each market held its own money
  const older = !!items && (!(p.app.adapter?.seatsOnly || items.some((x) => x.bySeat)) || !!a.account);
  const history = trades.enabled && (!trades.rows || trades.rows.length > 0);
  const fresh = !!items && !p.unread && !!p.positions.rows && !p.positions.rows.length && p.leftKnown && !p.left.data?.left.length && !history && !items.some((it) => isCreator(it, w) || isLpAuth(it, w)) && !gone.length && p.positions.markets.ordered.some((it) => marketGroup(it) === "live");
  /** as many trades as are about as high as the positions beside them */
  const lines = (p.positions.rows?.length ?? 0) + (p.left.data?.left.length ?? 0), beside = Math.min(8, Math.max(4, Math.ceil((lines * 84 + 40) / 60)));
  // the keyboard goes as the eye does: beside the positions History comes right after them, on a narrow page last. The keys let the two swap without being made anew
  const past = history ? <History key="history" trader={wallet} named={named} first={beside} className="xl:col-start-2 xl:row-start-1" /> : null;
  const mine = (
    <div key="markets" className={`flex min-w-0 flex-col gap-4 ${history ? "xl:col-span-2" : ""}`}>
      <LeanMyMarkets named={named} />
      {fresh ? <section aria-labelledby="top-markets"><div className="mb-2 flex items-center justify-between"><h2 id="top-markets" className="text-[15px] font-semibold">Markets</h2><Link href="/markets" className="text-[13px] text-[var(--accent-text)] underline underline-offset-2">All markets</Link></div><LeanHomeMarkets /></section> : null}
    </div>
  );
  return (
    <>
      {a.error && !a.account ? <Notice testid="lean-portfolio-error">Your balances could not be read. Trying again.</Notice> : null}
      <Summary p={p} faucet={faucet.enabled && p.inWallet != null && p.inWallet < LITTLE} />
      <div className={`grid items-start gap-4 ${history ? "xl:grid-cols-[minmax(0,1fr)_380px]" : ""}`}>
        <div className="flex min-w-0 flex-col gap-4 empty:hidden">
          <Positions p={p} named={named} poolsShown={(k) => gone.some((c) => c.holds && c.market.toBase58() === k)} />
          {older ? <AccountPanel /> : null}
        </div>
        {wide ? [past, mine] : [mine, past]}
      </div>
      <WalletBlock beside />
    </>
  );
};

/** another wallet starts from nothing: no figure of the one before it is added to its own */
export default function LeanPortfolio() { return <Page key={useLeanAccount().wallet?.toBase58() ?? ""} />; }

function Page() {
  const p = usePortfolio(), wallet = p.account.wallet?.toBase58() ?? null;
  return (
    <PageShell testid="lean-portfolio-page" title="Portfolio" wide="full">
      <DeploymentGate error={p.app.error} ready={!!p.app.adapter}>
        {/* as tall as the screen from the start: what arrives later then pushes nothing that is in sight */}
        {!wallet ? <ConnectPrompt what="see your portfolio" testid="lean-portfolio-connect" /> : <div className="flex min-h-[calc(100dvh-48px)] flex-col gap-4"><Body p={p} wallet={wallet} /></div>}
      </DeploymentGate>
    </PageShell>
  );
}
