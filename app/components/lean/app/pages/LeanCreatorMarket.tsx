"use client";

/**
 * /my-markets/<market>: one market for the person whose money is its pool. The pool meter, what the liquidity made, who is on the other side, what a price move would do, the fees,
 * the insurance fund, and taking out and adding. Others can stake in the fund (/stake); only the owner moves the vault.
 */
import { useEffect, useRef, useState, type FC } from "react";
import useSWR from "swr";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useIndexerEvents } from "@/hooks/lean/useLeanIndexer";
import { limitsView, withCap } from "@/lib/engine/addons/views/limits";
import { isOver } from "@/lib/engine/addons/views/market-order";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { closedMarketsOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { readBuffer } from "@/lib/engine/addons/buffer";
import { TWO_POTS } from "@/lib/engine/addons/views/stake";
import { sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { stageLine } from "@/lib/engine/addons/views/enable";
import { behind, EVENTS_ASKED, feesOf, moneyInOut, paidIn, poolResult, poolWorth } from "@/lib/engine/addons/views/pool-book";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";
import { BufferBlock, BufferPanel } from "../../addons/BufferPanel";
import { LiquidityWithdrawPanel } from "../../addons/LiquidityWithdrawPanel";
import { withinCore } from "../../addons/seat-ticket/pool";
import { pct } from "../../addons/fee-words";
import { MarketEarnings, claimWaits, useClaim, useEarnings } from "../../addons/CreatorEarnings";
import { EnableTradingBox } from "../../addons/MarketLimitsPanel";
import { ButtonLink, Card, Fact, Facts, Help, MarketLabel, Notice, Page, PoolFacts, PoolMeter, Rows, Segmented, Stat, moneyText, percentText } from "../../kit";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { StatusBadge, isCreator, isLpAuth, useOrderedMarkets } from "../shared";
import { ConnectPrompt, DeploymentGate } from "../ui";
import { useNamed } from "./portfolio/names";
import { AddLiquidity } from "./creator/AddLiquidity";
import { PriceRisk } from "./creator/PoolResult";

const keyOf = (s: string): PublicKey | null => { try { return new PublicKey(s); } catch { return null; } };
const worthOf = (units: bigint, mark: bigint) => ((units < 0n ? -units : units) * mark) / 1_000_000n;
const signed = (v: bigint | null | undefined) => (v === undefined ? "…" : v === null ? "–" : moneyText(v, { signed: true }));
const toneOf = (v: bigint | null | undefined) => (typeof v !== "bigint" || v === 0n ? null : v > 0n ? "long" as const : "short" as const);

/** the two columns of the page; on a phone one, with what is pressed second */
const col = "flex min-w-0 flex-col gap-1 max-lg:contents";

/**
 * The list's figure for the pool, while it is of the same moment as the pool's own balance. After a deposit or a withdrawal the balance is read at once and the list some seconds later: until then the list still
 * counts the money that has left, and the difference is no money "not paid in yet". The balance stands in for it
 */
export function useSameMoment(worth: bigint | null | undefined, pool: bigint | null): bigint | null {
  // a read that is on its way says nothing (undefined): the balance before it is still the last one known
  const last = useRef<{ worth?: bigint; /** what the list said when the balance moved */ then?: bigint | null }>({});
  if (typeof worth === "bigint" && last.current.worth !== worth) last.current = { worth, ...(last.current.worth === undefined ? {} : { then: pool }) };
  return typeof worth === "bigint" && last.current.then !== undefined && last.current.then === pool ? worth : pool;
}

/** what the market made its owner, as one figure: what the vault made or lost (from the chain's own record of what went in and came out) and the fees. What of it is not paid yet is said under it */
export const Result: FC<{ /** deposits and withdrawals sent from here */ sent: readonly string[]; /** the meter's figure */ pool: bigint | null; worth: bigint | null | undefined; lpPortfolio: string | null; /** the program that pays the fees out */ launcher: string | null; fees: bigint | null | undefined; /** the vault's part of the fees that is not paid in yet */ waits?: bigint | null; /** of `fees`, what is still to be claimed */ claimable?: bigint; /** what traders paid into the vault when they opened */ spread?: bigint | null; /** what traders hold open against the vault now, both sides at the market's price; not given = not known */ open?: bigint | null; /** the market has ended: its last price stands, and nothing changes with it any more */ ended?: boolean }> = (p) => {
  const { sent, pool, worth, lpPortfolio, launcher, fees, waits = 0n, claimable = 0n, open, ended = false } = p;
  const [late, setLate] = useState(false);
  const events = useIndexerEvents({ actor: lpPortfolio, limit: EVENTS_ASKED }, late ? 3_000 : undefined);
  const missing = !!events.rows && behind(events.rows, sent);
  useEffect(() => setLate(missing), [missing]);
  const io = !lpPortfolio || !events.enabled ? null : missing ? undefined : events.rows ? moneyInOut(events.rows, lpPortfolio, launcher) : events.error ? null : undefined;
  const result = worth === undefined || io === undefined ? undefined : worth === null || io === null ? null : poolResult(worth, io);
  const net = result === undefined || fees === undefined ? undefined : result === null || fees === null || waits === null ? null : result + fees + waits;
  const money = (v: bigint | null | undefined) => (v === undefined ? "…" : moneyText(v));
  const due = typeof worth === "bigint" && pool !== null ? worth - pool : null;
  const lost = typeof net === "bigint" && net < 0n;
  const unpaid = claimable + (waits ?? 0n) + (due !== null && due > 0n ? due : 0n);
  return (
    <Card title="Your vault" testid="creator-result" pad className="max-lg:order-1">
      <div className="flex flex-wrap items-start gap-x-10 gap-y-3">
        <Stat label={lost ? "You lost so far" : "You made so far"} help="Your fees, and what your vault made or lost. A stake of yours in the insurance fund is not counted."><span data-testid="creator-result-net" className={`fig text-price font-semibold ${toneOf(net) === "long" ? "text-long" : toneOf(net) === "short" ? "text-short" : ""}`}>{money(lost ? -net : net)}</span></Stat>
        <Stat label="In the vault"><span data-testid="creator-result-worth" className="fig text-xl font-medium">{money(pool ?? worth)}</span></Stat>
      </div>
      {open === 0n || ended ? null : <p data-testid="creator-result-moves" className="mt-2 text-ink">Changes with the price while {typeof open === "bigint" && open >= 10_000n ? <><span className="fig">{moneyText(open)}</span> of trades are</> : "trades are"} open.</p>}
      {typeof net === "bigint" && unpaid >= 10_000n ? <p data-testid="creator-result-unpaid" className="mt-2 text-soft">Counted in it and not paid yet: <span className="fig">{moneyText(unpaid)}</span>.</p> : null}
      <Facts className="mt-3">
        <Fact label="Fees to you" testid="creator-result-fees" help="Your part of the trading fees: paid and waiting.">{money(fees)}</Fact>
        <Fact label="Vault result" tone={toneOf(result)} testid="creator-result-pool" help="What is in the vault and what is not paid in yet, plus what you took out, less what you put in: what traders' wins and losses, the spread and the vault's part of the trading fees did to it. That part counts from the day it is paid in.">{signed(result)}</Fact>
        {"spread" in p ? <Fact label="Spread and size cost, counted in it" testid="creator-paid-in" help="What traders paid so far when they opened a position. It is in the vault already, and in the vault result.">{money(p.spread)}</Fact> : null}
        {waits !== null && waits >= 10_000n ? <Fact label="Fees on their way to the vault" testid="creator-result-waits" help="The vault's part of the trading fees that is not paid in yet. It goes in with the next payout.">{money(waits)}</Fact> : null}
      </Facts>
      <Facts className="mt-3 border-t border-line pt-3">
        <Fact label="You put in" testid="creator-result-put">{money(io === undefined ? undefined : io?.put ?? null)}</Fact>
        <Fact label="Taken out" testid="creator-result-taken">{money(io === undefined ? undefined : io?.taken ?? null)}</Fact>
        {due !== null && (due >= 10_000n || due <= -10_000n) ? <Fact label="Not paid in yet" testid="creator-result-due" help="What open positions owe the vault at this price. It is yours in the result and is paid in as they close or settle.">{signed(due)}</Fact> : null}
      </Facts>
    </Card>
  );
};

/** the market as it runs: everything on the page that needs its live figures */
const Running: FC<{ it: MarketItem; name: string; wallet: PublicKey | null }> = ({ it, name, wallet }) => {
  const app = useLeanApp(), lm = useLeanMarkets(), account = useLeanAccount(), ctx = app.addons.ctx;
  const id = it.address.toBase58(), per = tokensPer(it), mark = it.markPrice, lp = !!wallet && isLpAuth(it, wallet), busy = lm.busy !== null;
  const input = it.limitsInput ? withCap(it.limitsInput, it.tokenPrice) : null, raw = input ? limitsView(input) : it.limits, view = raw && withinCore(raw, it);
  const ended = it.status !== undefined && it.status !== STATUS.ACTIVE, closesOnly = ended || !!it.halted || !!openBlockLine(it);
  const cfg = it.riskCfg, lpPortfolio = it.limitsInput?.cfg.lpPortfolio.toBase58() ?? null;

  const liq = useSWR(ctx && cfg && wallet ? ["lp-liquidity", cfg.toBase58(), wallet.toBase58(), lm.pressCount] : null, () => readLiquidity(ctx!, { cfgAddress: cfg!, wallet: wallet! }), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  const buffer = useSWR(ctx ? ["loss-buffer", id] : null, () => readBuffer(ctx!, it.address), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const events = useIndexerEvents({ market: id, limit: EVENTS_ASKED }), paid = !input || !events.enabled ? null : events.rows ? paidIn(events.rows, input.cfg) : events.error ? null : undefined;
  const earnings = useEarnings(ctx, it.record ? [it.record] : []), mine = earnings.data?.get(id), earned = mine && wallet && mine.creator.equals(wallet) ? mine : null;
  // the list names no creator for a market that is not verified; the launch record that the fees are read from does
  const creator = !!wallet && (isCreator(it, wallet) || !!earned);
  const claiming = useClaim(ctx, wallet, (fresh) => (fresh ? earnings.mutate((old) => new Map([...(old ?? []), ...fresh]), { revalidate: false }) : earnings.mutate()));

  const worth = liq.data?.book ? poolWorth(liq.data.book) : liq.error ? null : liq.data ? null : !wallet || !cfg ? null : undefined;
  const fees = !it.record || !wallet ? 0n : earned ? feesOf(earned).toYou : mine ? 0n : earnings.data || earnings.error ? null : undefined;
  const pool = useSameMoment(worth, input ? input.lpEquity : null);
  const lpSigned = input?.lpSigned ?? null, held = view ? { long: view.usersLong, short: view.usersShort } : null;
  // the bar shows what is taken of the pool; that nothing new opens is said once, under it
  const room = (units: bigint | undefined) => (view === null || view === undefined || input?.lpEquity === 0n ? null : worthOf(units!, mark));
  const crowd = view ? (view.utilBuyBps >= view.utilSellBps ? { side: "long" as const, bps: view.utilBuyBps } : { side: "short" as const, bps: view.utilSellBps }) : null;
  const [move, setMove] = useState<"out" | "add">("out");
  // kept here: a result line that is dismissed takes its transaction with it
  const [sent, setSent] = useState<readonly string[]>([]), noteSent = (s: string) => setSent((was) => (was.includes(s) ? was : [...was, s]));
  useEffect(() => { for (const r of lm.lpResults) if (cfg && r.cfg === cfg.toBase58() && r.outcome.kind === "sent") noteSent(r.outcome.signature); }, [lm.lpResults]); // eslint-disable-line react-hooks/exhaustive-deps
  const over = isOver(it), needsEnable = !!it.trading && it.trading.stage !== "ready" && !over && !!wallet && isCreator(it, wallet);

  return (
    <div className="flex min-h-[calc(100dvh-48px)] flex-col gap-1 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:content-start lg:items-start">
      <div className={col}>
        {it.trading && it.trading.stage !== "ready" ? <div data-testid="creator-stage" className="max-lg:order-1">{needsEnable && lm.enableTrading ? <EnableTradingBox ctx={ctx} item={it} id={id} busy={busy} connected wallet={wallet!} onEnable={(...a) => void lm.enableTrading!(...a)} walletBalance={account.tokenBalance} status={lm.status} /> : <Notice tone="warn">{stageLine(it.trading, over)}</Notice>}</div> : null}
        {lp ? <Result sent={sent} pool={pool} worth={worth} lpPortfolio={lpPortfolio} launcher={ctx?.dep.launcher?.program.toBase58() ?? null} fees={fees} waits={mine ? feesOf(mine).toVault : 0n} claimable={earned?.claimable ?? 0n} spread={paid} open={held ? worthOf(held.long, mark) + worthOf(held.short, mark) : null} ended={ended} /> : null}
        <Card testid="creator-pool" pad className={lp ? "max-lg:order-3" : "max-lg:order-1"}>
          <PoolMeter size="l" title="Vault" pool={pool} longUsed={held ? worthOf(held.long, mark) : null} longRoom={room(view?.roomBuy)} shortUsed={held ? worthOf(held.short, mark) : null} shortRoom={room(view?.roomSell)}>
            <PoolFacts spread={view ? percentText(Number(view.spreadBps) / 100) : null} sizeCost={crowd ? percentText(Number(crowd.bps) / 100) : null} sizeSide={crowd && crowd.bps > 0n ? crowd.side : null} sizeHelp={sizeCostHelp({ terms: input?.cfg })} costs={!!crowd && crowd.bps > 0n} buffer={buffer.data ? buffer.data.money : null} />
          </PoolMeter>
          {closesOnly && !ended ? <p className="mt-2 text-warn">{openBlockLine(it) ?? "No new positions now: traders can only close."}</p> : null}
          {/* an ended market's last price stands */}
          {lpSigned !== null && !ended ? <div className="mt-3 border-t border-line pt-3"><PriceRisk name={name} lpSigned={lpSigned} mark={mark} worth={pool} /></div> : null}
        </Card>
        <Card title="Against the vault" testid="creator-against" className="max-lg:order-4">
          <div className="px-3 pb-2">
            <Facts>
              <Fact label={<span className="text-long">Long</span>} testid="creator-long">{held ? moneyText(worthOf(held.long, mark)) : "–"}</Fact>
              <Fact label={<span className="text-short">Short</span>} testid="creator-short">{held ? moneyText(worthOf(held.short, mark)) : "–"}</Fact>
            </Facts>
          </div>
          {held && held.long === 0n && held.short === 0n ? <p className="px-3 pb-3 text-soft">Nobody holds a position now.</p> : null}
        </Card>
      </div>

      <div className={col}>
        {lp && ctx && cfg ? (
          <Card testid="creator-move" pad className="max-lg:order-2">
            {!ended ? <Segmented label="Take out or add" value={move} onChange={setMove} options={[{ id: "out", label: "Take out", testid: "creator-move-out" }, { id: "add", label: "Add", testid: "creator-move-add" }]} /> : <h2 className="text-lead font-semibold">Take out</h2>}
            {move === "out" || ended
              ? <LiquidityWithdrawPanel waits={claimWaits(earnings.data, it.address, wallet)} ctx={ctx} cfgAddress={cfg} wallet={wallet!} busy={busy} status={lm.status} onWithdraw={lm.lpWithdraw} onEnd={lm.endMarket} onSettle={lm.settleOthers} onNotice={lm.giveNotice} onCloseLeft={lm.closeLeft} pressCount={lm.pressCount} results={lm.lpResults} onDismiss={lm.dismissLpResult} />
              : <div className="mt-3"><AddLiquidity key={wallet!.toBase58()} locked={!!it.lock && !liq.data?.lock?.ended} ended={!!liq.data?.lock?.ended} ctx={ctx} wallet={wallet!} market={it.address} disabled={busy} onSent={noteSent} after={() => { void liq.mutate(); void lm.refresh(); }} /></div>}
          </Card>
        ) : <div className="max-lg:order-2">{wallet ? <Card pad testid="creator-readonly"><p className="text-soft">Only the wallet that owns this market&apos;s vault can move it.</p></Card> : <ConnectPrompt what="see this market's result and move your money" testid="creator-connect" />}</div>}
        {creator && earned ? (
          <Card title="Fees" testid="creator-fees" pad className="max-lg:order-5">
            <MarketEarnings e={earned} c={claiming} disabled={busy} />
            <Facts className="mt-3">
              <Fact label="To you">{pct(earned.shareBps)}</Fact>
              {earned.liquidityBps > 0n && <Fact label="Into your vault">{pct(earned.liquidityBps)}</Fact>}
              <Fact label="To the insurance fund">{pct(earned.bufferBps)}</Fact>
            </Facts>
          </Card>
        ) : null}
        {ctx ? <Card title="Insurance fund" testid="creator-buffer" pad className="max-lg:order-6"><BufferBlock ctx={ctx} wallet={creator ? wallet : null} market={it.address} balance={account.tokenBalance} name={name} over={over} />{lp ? <p data-testid="creator-two-pots" className="mt-3 text-label text-soft">{TWO_POTS}</p> : null}{!creator && wallet ? <BufferPanel ctx={ctx} wallet={wallet} market={it.address} balance={account.tokenBalance} name={name} disabled={busy} over={over} title="Your stake" /> : null}</Card> : null}
        <Card title="When it ends" testid="creator-ends" pad className="max-lg:order-7">
          {ended ? <p data-testid="creator-ends-said" className="text-soft">It has ended or is ending: positions settle at its last price, and the vault's owner can take out what is left in it{it.lock ? ", but not before 7 days after a public notice" : ""}.</p>
            : <p className="flex items-center gap-1 text-soft">You can end it only after a day without a price. <Help label="when a market ends" align="right">It ends when a trader owes more than the insurance fund can pay, or, after a day without a price, when somebody ends it. Then everybody leaves at its last price.</Help></p>}
        </Card>
      </div>
    </div>
  );
};

export default function LeanCreatorMarket() {
  const params = useParams<{ market: string }>(), id = String(params?.market ?? ""), key = keyOf(id);
  const app = useLeanApp(), w = useWalletCompat(), m = useOrderedMarkets(), lm = useLeanMarkets(), account = useLeanAccount();
  const wallet = w.publicKey ?? null, it = m.items?.find((x) => x.address.toBase58() === id), gone = it ? undefined : closedMarketsOf(m.items).find((c) => c.market.toBase58() === id);
  const n = useNamed(app.addons.ctx, m.items, key && m.items ? [id] : [])(id);
  const busy = lm.busy !== null, ctx = app.addons.ctx;
  return (
    <Page testid="creator-page" title={it || gone ? <MarketLabel it={{ ...it, mint: n.mint ?? it?.mint }} name={n.name} size={32} text="l" side={it ? <StatusBadge it={it} /> : null} sub={it ? <span className="fig">{tokenPxText(it.markPrice, tokensPer(it))}</span> : "Closed"} /> : "Your market"}
      actions={it ? <><ButtonLink href={`/trade/${id}`}>Trade</ButtonLink><ButtonLink href={`/analytics/${id}`} kind="quiet">Statistics</ButtonLink></> : undefined}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {it ? <Running key={`${id}:${wallet?.toBase58() ?? ""}`} it={it} name={n.name} wallet={wallet} />
          : gone && wallet && ctx ? (
            <Card pad testid="creator-closed">
              <p className="text-soft">{gone.lock ? "This market is closed. Money left in its vault may still be paid, but not before 7 days after the creator's public notice." : "This market is closed. Money left in its vault may still be paid: press Withdraw to find out."}</p>
              <BufferPanel ctx={ctx} wallet={wallet} market={gone.market} balance={account.tokenBalance} disabled={busy} title="Insurance fund" over />
              {gone.riskCfg && gone.lpAuth?.equals(wallet) ? <LiquidityWithdrawPanel ctx={ctx} cfgAddress={gone.riskCfg} wallet={wallet} busy={busy} status={lm.status} onWithdraw={lm.lpWithdraw} onEnd={lm.endMarket} onSettle={lm.settleOthers} onNotice={lm.giveNotice} onCloseLeft={lm.closeLeft} pressCount={lm.pressCount} results={lm.lpResults} onDismiss={lm.dismissLpResult} /> : null}
            </Card>
          ) : !m.items ? (m.error || m.addonsError ? <Notice tone="warn" testid="creator-error">The market could not be read. Trying again.</Notice> : <Card testid="creator-loading"><Rows n={3} /></Card>)
          : <Notice testid="creator-none" action={<ButtonLink href="/portfolio" size="s">Portfolio</ButtonLink>}>There is no market at this address.</Notice>}
      </DeploymentGate>
    </Page>
  );
}
