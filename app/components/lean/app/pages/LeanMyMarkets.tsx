"use client";

/** The part of the portfolio about the markets a wallet runs: what they earned, its liquidity and its loss buffer in them, and Enable trading where setup is unfinished. */
import { useState, type ReactNode } from "react";
import type { PublicKey } from "@solana/web3.js";
import { ButtonLink } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { stageLine } from "@/lib/engine/addons/views/enable";
import { STATUS } from "@percolator/lean";
import { lpLockedByRecords } from "@/lib/engine/addons/views/lp-withdraw";
import { NAMELESS } from "@/lib/engine/addons/views/market-names";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { closedMarketsOf, feedUnchecked, listIncomplete, holdsLiquidity, type ClosedMarket, type MarketItem } from "@/lib/engine/addons/views/read";
import { EnableTradingBox } from "../../addons/MarketLimitsPanel";
import { MarketNotes } from "../../addons/UserTokenNotes";
import { BufferPanel, BufferStakes } from "../../addons/BufferPanel";
import { LiquidityWithdrawPanel, LpResultLine } from "../../addons/LiquidityWithdrawPanel";
import { FeesToLiquidity } from "../../addons/FeesToLiquidity";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { CLAIM_ALL_FLOOR, EarningsTotal, MarketEarnings, Said, useClaim, useEarnings } from "../../addons/CreatorEarnings";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { AddressLine, Card, MarketLabel, NextStep, Rows, StatTile, ring } from "../kit";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { StatusBadge, isCreator, isLpAuth, openInterestNotional, useOrderedMarkets } from "../shared";
import { ActionStatus, DeploymentGate, Notice, Retrying, usd } from "../ui";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";
import type { Named } from "./portfolio/names";

type Wallet = NonNullable<ReturnType<typeof useWalletCompat>["publicKey"]>;
/** what the withdraw panel needs from the page (null ctx = nothing to withdraw with yet) */
type Withdraw = { ctx: AddonsContext | null; lm: MarketLimitsData; busy: boolean };
const WithdrawPanel = ({ w, cfg, wallet }: { w: Withdraw; cfg: ClosedMarket["riskCfg"]; wallet: Wallet }) =>
  w.ctx && cfg ? <LiquidityWithdrawPanel ctx={w.ctx} cfgAddress={cfg} wallet={wallet} busy={w.busy} status={w.lm.status} onWithdraw={w.lm.lpWithdraw} onEnd={w.lm.endMarket} onClear={w.lm.clearRecords} onSettle={w.lm.settleOthers} pressCount={w.lm.pressCount} results={w.lm.lpResults} onDismiss={w.lm.dismissLpResult} /> : null;

const block = "border-t border-[var(--border)] px-4 py-4 sm:px-5", tiles = "mt-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4";

/** a market whose account is gone (closed): the network may still pay what the settlement accounts and the LP hold; the test run before sending says whether it does */
function ClosedMarketCard({ c, wallet, w, fees, named }: { c: ClosedMarket; wallet: Wallet; w: Withdraw; fees?: ReactNode; named: Named }) {
  const id = c.market.toBase58(), n = named(id);
  return (
    <div data-testid={`lean-my-closed-${id}`} className={block}>
      <MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} sub={<>{c.earlier ? "Not listed any more" : "Closed"} · <AddressLine bare address={id} label="address" /></>} />
      {c.earlier ? null : <p className="mt-3 text-[13px] text-[var(--text)]">It was not found on the network any more. Liquidity left in it may still be paid: press Withdraw to find out.</p>}
      <div className={tiles}>{fees}{w.ctx ? <BufferPanel ctx={w.ctx} wallet={wallet} market={c.market} disabled={w.busy} /> : null}
        {c.lpAuth && c.lpAuth.equals(wallet) ? <div className="col-span-2 [&>div]:mt-0"><WithdrawPanel w={w} cfg={c.riskCfg} wallet={wallet} /></div> : null}</div>
    </div>
  );
}

function MyMarketCard({ it, name, mint, busy, wallet, onEnable, w, fees, intoPool, balance }: { balance?: bigint | null; /** the creator's fees of this market */ fees?: ReactNode; /** ... and adding them to its liquidity */ intoPool?: ReactNode; it: MarketItem; name: string; mint: string | null; busy: boolean; wallet: Wallet; onEnable?: Parameters<typeof EnableTradingBox>[0]["onEnable"]; w: Withdraw }) {
  const id = it.address.toBase58(), group = marketGroup(it), oi = openInterestNotional(it), lp = isLpAuth(it, wallet);
  const needsEnable = !!it.trading && it.trading.stage !== "ready" && group !== "ended" && isCreator(it, wallet); // only the creator can enable (enable.ts); a market listed only because this wallet can withdraw from it gets the withdraw panel alone
  const held = !!it.limitsInput && lpLockedByRecords(it.limitsInput.cfg, it.status ?? null), out = holdsLiquidity(it) && lp, /** in a market that ends a part can stay as cover, and without its records nobody knows */ free = !!it.limitsInput && it.status === STATUS.ACTIVE && !held;
  return (
    <div data-testid={`lean-my-market-${id}`} className={block}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <MarketLabel it={{ ...it, mint: mint ?? it.mint }} name={name} href={`/trade/${id}`} testid={`lean-my-market-name-${id}`} size={36} side={<StatusBadge it={it} />} sub={<MarketNotes it={it} />} />
        <div className="flex gap-2 max-md:[&_a]:min-h-11">
          <ButtonLink href={`/my-markets/${id}`} variant="secondary" size="sm"><span data-testid={`lean-my-market-open-${id}`}>Manage</span></ButtonLink>
          <ButtonLink href={`/trade/${id}`} variant="secondary" size="sm"><span data-testid={`lean-my-market-trade-${id}`}>Trade</span></ButtonLink>
          <ButtonLink href={`/analytics/${id}`} variant="secondary" size="sm"><span data-testid={`lean-my-market-analytics-${id}`}>Statistics</span></ButtonLink>
        </div>
      </div>
      {it.trading && it.trading.stage !== "ready" && !needsEnable ? <p data-testid={`lean-my-market-stage-${id}`} className="mt-3 text-[13px] text-[var(--warning)]">{stageLine(it.trading)}</p> : null}
      <div className={tiles}>
        {fees}
        <StatTile label={lp ? "Your liquidity" : "Liquidity"} testid={`lean-my-market-liquidity-${id}`} value={it.trading ? usd(it.trading.lpEquity) : null} sub={out ? (held ? "Held while positions are open" : free ? "Free to withdraw" : null) : null} />
        {w.ctx ? <BufferPanel ctx={w.ctx} wallet={wallet} market={it.address} disabled={w.busy} /> : null}
        <StatTile label="Open interest" testid={`lean-my-market-oi-${id}`} value={oi == null ? null : usd(oi)} sub={<>Price <span data-testid={`lean-my-market-mark-${id}`} className="tabular-nums text-[var(--text)]">{tokenPxText(it.markPrice, tokensPer(it))}</span></>} />
      </div>
      {intoPool}
      {out ? (
        <details className="group mt-2">
          <summary className={`inline-flex min-h-10 cursor-pointer select-none items-center gap-1.5 rounded-sm text-[13px] font-medium text-[var(--accent-text)] ${ring}`}><span aria-hidden="true" className="transition-transform group-open:rotate-90 motion-reduce:transition-none">›</span>Withdraw liquidity</summary>
          <WithdrawPanel w={w} cfg={it.riskCfg} wallet={wallet} />
        </details>
      ) : null}
      {needsEnable ? <EnableTradingBox item={it} id={id} busy={busy} connected wallet={wallet} onEnable={onEnable} walletBalance={balance} /> : null}
    </div>
  );
}

export default function LeanMyMarkets({ named }: { /** what the page calls a market, listed or not */ named?: Named }) {
  const app = useLeanApp(), w = useWalletCompat(), m = useOrderedMarkets(), lm = useLeanMarkets();
  const account = useLeanAccount(), accountBusy = account.actions.busy !== null, busy = lm.busy !== null || accountBusy;
  const [showEnded, setShowEnded] = useState(false);
  const wallet = w.publicKey ?? null;
  const called: Named = named ?? ((k) => { const it = m.items?.find((x) => x.address.toBase58() === k); return it ? { name: m.nameOf(it), mint: it.mint ?? null, listed: true, per: tokensPer(it) } : { name: NAMELESS, mint: null, listed: false, per: null }; });
  // every market whose liquidity accounts this wallet can withdraw from is listed, whatever the launcher's verified flag says (that flag only decides what others are offered to trade)
  const mine = m.ordered.filter((it) => isCreator(it, wallet) || isLpAuth(it, wallet));
  const partial = listIncomplete(m.items) || feedUnchecked(m.items, wallet?.toBase58());
  const closedMine = wallet ? closedMarketsOf(m.items).filter((c) => (!!c.creator && c.creator.equals(wallet)) || (!!c.lpAuth && c.lpAuth.equals(wallet))) : [];
  const active = mine.filter((it) => marketGroup(it) !== "ended");
  // an ended market that still holds money in any of its three accounts is always listed (never behind the toggle); only empty ones are folded
  const endedAll = mine.filter((it) => marketGroup(it) === "ended");
  const closedHolding = closedMine.filter((c) => c.holds), closedEmpty = closedMine.filter((c) => !c.holds);
  const wd: Withdraw = { ctx: app.addons.ctx, lm, busy };
  // fees of the markets this wallet launched: an ended market can still hold some. Whose they are is what the record itself says (`earned`): a market off the list does not name its creator
  const earnings = useEarnings(app.addons.ctx, [...mine.flatMap((it) => (it.record ? [it.record] : [])), ...closedMine.flatMap((c) => (c.record ? [c.record] : []))]);
  const claiming = useClaim(app.addons.ctx, wallet, (fresh) => (fresh ? earnings.mutate((old) => new Map([...(old ?? []), ...fresh]), { revalidate: false }) : earnings.mutate()));
  const earned = [...(earnings.data?.values() ?? [])].filter((e) => !!wallet && e.creator.equals(wallet));
  const feesOf = (market: PublicKey, /** it has a launch record of this wallet, so it can earn */ earns: boolean) => { const e = earned.find((x) => x.market.equals(market)); return e ? <MarketEarnings e={e} c={claiming} disabled={busy} /> : earns && app.addons.ctx ? <StatTile label="Earned" value={earnings.data || earnings.error ? null : undefined} /> : null; };
  // a creator's fees into the liquidity: only where there is some that this wallet can take out again, and where the fees are paid to it
  const intoPool = (it: MarketItem) => { const e = earned.find((x) => x.market.equals(it.address)); return e && e.shareBps > 0n && wallet && app.addons.ctx && marketGroup(it) !== "ended" && it.trading?.stage === "ready" && isLpAuth(it, wallet)
    ? <FeesToLiquidity key={wallet.toBase58()} ctx={app.addons.ctx} wallet={wallet} e={e} stale={isMarketStale(it) || it.priceCheck === "old"} disabled={busy || claiming.busy !== null} after={() => earnings.mutate()} /> : null; };
  // fees that wait are money too, and the answer of a claim is read on the card it was pressed on
  const holds = (it: MarketItem) => { const k = it.address.toBase58(); return holdsLiquidity(it) || earned.some((e) => e.market.equals(it.address) && e.claimable > 0n) || claiming.busy === k || claiming.said?.of === k; };
  const holding = endedAll.filter(holds), ended = endedAll.filter((it) => !holds(it));
  // a card shows the wallet's buffer in its own market; the others come below
  const carded = new Set([...active, ...holding, ...(showEnded ? ended : [])].map((it) => it.address.toBase58()).concat(closedHolding.map((c) => c.market.toBase58())));
  const claimSaid = claiming.said && claiming.said.of !== "all" && !carded.has(claiming.said.of) ? claiming.said : null; // its market left the list with its last money
  // the answer of a press stays until dismissed, also when the market it was about is no longer listed (its last atoms are out)
  const panelCfgs = new Set<string>(!wallet ? [] : [...active, ...holding].filter((it) => holdsLiquidity(it) && isLpAuth(it, wallet)).map((it) => it.riskCfg!.toBase58()).concat(closedHolding.filter((c) => c.riskCfg && c.lpAuth && c.lpAuth.equals(wallet!)).map((c) => c.riskCfg!.toBase58())));
  const orphans = lm.lpResults.filter((r) => !panelCfgs.has(r.cfg));
  const resultName = (cfg: string): string => { const it = (m.items ?? []).find((x) => x.riskCfg?.toBase58() === cfg); const gone = closedMine.find((c) => c.riskCfg?.toBase58() === cfg)?.market ?? it?.address; return gone ? called(gone.toBase58()).name : NAMELESS; };
  const onEnable = lm.enableTrading ? (...a: Parameters<NonNullable<typeof lm.enableTrading>>) => void lm.enableTrading!(...a) : undefined;
  const launch = (first?: boolean) => <ButtonLink href="/create" variant={first ? "primary" : "secondary"} size="sm" className="pointer-coarse:min-h-10" data-testid="lean-my-markets-launch">Launch a market</ButtonLink>;
  const card = (it: MarketItem, enable = false) => <MyMarketCard balance={account.tokenBalance} key={it.address.toBase58()} it={it} name={called(it.address.toBase58()).name} mint={called(it.address.toBase58()).mint} busy={busy} wallet={wallet!} onEnable={enable ? onEnable : undefined} w={wd} fees={feesOf(it.address, isCreator(it, wallet) && !!it.record)} intoPool={intoPool(it)} />;
  const none = mine.length === 0 && closedMine.length === 0, folded = ended.length + closedEmpty.length;
  if (!wallet) return null;

  return (
    <DeploymentGate error={app.error} ready={!!app.adapter}>
      <div id="markets" data-testid="lean-my-markets" className="flex scroll-mt-24 flex-col gap-4">
        <ActionStatus status={lm.status} error={lm.actionError} testid="lean-my-markets-status" />
        {orphans.length > 0 ? <div data-testid="lean-my-markets-results">{orphans.map((r) => <LpResultLine key={r.id} r={r} label={resultName(r.cfg)} onDismiss={lm.dismissLpResult} />)}</div> : null}
        {claimSaid ? <Said c={claiming} of={claimSaid.of} /> : null}
        {!m.items ? ((m.error || m.addonsError) ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-my-markets-error" /> : <Card title="My markets" testid="lean-my-markets-loading"><Rows n={1} /></Card>)
          : none && partial ? <Notice tone="warn" testid="lean-my-markets-incomplete">Could not load your markets. This says nothing about what you have. Trying again.</Notice>
          : none ? <NextStep testid="lean-my-markets-empty" action={launch(true)}>You have not launched a market yet. A launched market pays you a share of its fees.</NextStep> : (
            <Card title="My markets" count={active.length} testid="lean-my-markets-list" right={launch()}>
              {partial ? <p data-testid="lean-my-markets-incomplete" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--warning)] sm:px-5">Part of your list could not be loaded, so it may be incomplete. Trying again.</p> : null}
              {earned.filter((e) => e.claimable >= CLAIM_ALL_FLOOR).length > 1 || claiming.said?.of === "all" ? <EarningsTotal list={earned} c={claiming} disabled={busy} /> : null}
              {earnings.error && !earnings.data ? <p data-testid="earnings-error" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--warning)] sm:px-5">Your fees could not be read. Trying again.</p> : null}
              <div className={active.length + holding.length + closedHolding.length > 1 ? "grid gap-px xl:grid-cols-2 xl:[&>*:nth-child(even)]:border-l" : ""}>
              {active.map((it) => card(it, true))}
              {holding.map((it) => card(it))}
              {closedHolding.map((c) => <ClosedMarketCard key={c.market.toBase58()} c={c} wallet={wallet} w={wd} fees={earned.some((e) => e.market.equals(c.market) && e.claimable + e.claimed > 0n) ? feesOf(c.market, true) : null} named={called} />)}
              </div>
              {folded > 0 ? (
                <div data-testid="lean-my-markets-ended">
                  <button type="button" data-testid="lean-my-markets-ended-toggle" aria-expanded={showEnded} onClick={() => setShowEnded((v) => !v)}
                    className={`min-h-10 w-full border-t border-[var(--border)] px-4 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text)] sm:px-5 ${ring}`}>{showEnded ? "Hide" : "Show"} ended markets ({folded})</button>
                  {showEnded ? <>{ended.map((it) => card(it))}{closedEmpty.map((c) => { const k = c.market.toBase58(), n = called(k); return (
                    <div key={k} data-testid={`lean-my-closed-empty-${k}`} className={block}><MarketLabel it={{ mint: n.mint ?? undefined, asset: n.name }} name={n.name} size={24} sub={<>Closed; nothing is left in its accounts · <AddressLine bare address={k} label="address" /></>} /></div>
                  ); })}</> : null}
                </div>
              ) : null}
            </Card>
          )}
        {m.items ? <BufferStakes ctx={app.addons.ctx} wallet={wallet} named={called} except={carded} /> : null}
      </div>
    </DeploymentGate>
  );
}
