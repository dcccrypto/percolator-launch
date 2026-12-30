"use client";

/**
 * Market info, for a trader: how much liquidity, how much can be traded each way, what leverage and when more, how it is protected, what it costs. The raw rules are one tap away.
 * The funding and limit updates are sent by the keeper on its own (relay crank and RiskController crank), so only the market's creator is offered them.
 */
import type { FC, ReactNode } from "react";
import Link from "next/link";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, limitsView, withCap, xs, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { marketLeverage } from "@/lib/engine/addons/seat/leverage";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { CLOSING, OTHERS_CLOSE } from "@/lib/engine/addons/seat/words";
import { tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { POOL_LOOK_LINE } from "@/lib/engine/addons/views/user-price";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { BufferAdd } from "../../addons/BufferPanel";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import type { useOrderedMarkets } from "../shared";
import { ActionStatus, shortKey, usd } from "../ui";
import { withinCore } from "../../addons/seat-ticket/pool";
import { Button, Fact, Facts, Help, ring } from "../../kit";

export const pct = (bps: bigint) => `${(Number(bps) / 100).toFixed(2)}%`;
/** a question and its answer in one line; what stands behind it is one press away */
const Answer: FC<{ q: string; testid: string; more?: ReactNode; children: ReactNode }> = ({ q, testid, more, children }) => (
  <div data-testid={testid}>
    <dt className="flex items-center gap-1.5 text-soft">{q}{more ? <Help label={q.toLowerCase()}>{more}</Help> : null}</dt>
    <dd className="mt-0.5 text-ink">{children}</dd>
  </div>
);
const Sub: FC<{ children: ReactNode }> = ({ children }) => <span className="mt-1 block first:mt-0">{children}</span>;

export const MarketInfo: FC<{ it: MarketItem; m: ReturnType<typeof useOrderedMarkets> }> = ({ it, m }) => {
  const w = useWalletCompat(), acct = useLeanAccount(), ctx = useLeanApp().addons.ctx;
  const busy = m.busy !== null, per = tokensPer(it), input = it.limitsInput ? withCap(it.limitsInput, it.tokenPrice) : null, raw = input && input !== it.limitsInput ? limitsView(input) : it.limits, limits = raw && withinCore(raw, it);
  const mine = !!w.publicKey && !!it.creator && w.publicKey.equals(it.creator);
  const worth = (units: bigint) => usd((units * it.markPrice) / 1_000_000n, 0);
  const lever = input ? marketLeverage(input) : null;
  const line = closeLineOf(it);
  /** what an opening needs at the leverage in force (the program refuses less, 1025), and a market whose vault is not read says nothing */ const open = limits?.baseImrBps ?? (it.bySeat ? null : it.margins?.imBps ?? null);
  const fee = it.margins?.tradeFeeBps, spread = limits?.spreadBps, forced = it.coreState?.liqFeeBps;
  return (
    <div data-testid="lean-market-info" className="p-4 text-body">
      {it.trading && it.trading.stage !== "ready" && <div className="mb-4"><EnableTradingBox walletBalance={acct.tokenBalance} item={it} id={it.address.toBase58().slice(0, 6)} busy={busy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(...x) => void m.enableTrading(...x)} status={m.status} /></div>}
      <dl className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))]">
        <Answer q="Vault" testid="info-liquidity" more="A larger vault means more room to trade and more leverage, both only up to the market's limit and what the token's own pools allow.">
          {input ? <>{usd(input.lpEquity, 0)} takes the other side of your trades</> : "–"}
        </Answer>
        <Answer q="How much can be traded now" testid="info-room" more="For all traders together. Your own largest order also depends on your money: the order box shows it.">
          {limits ? <>Long up to <span className="fig">{worth(limits.roomBuy)}</span> more, short up to <span className="fig">{worth(limits.roomSell)}</span> more</> : "–"}
        </Answer>
        <Answer q="Leverage" testid="info-leverage" more={lever?.why}>
          {lever ? <>Up to {xs(lever.x100).replace("x", "×")}</> : "–"}
        </Answer>
        <Answer q="What it costs" testid="info-cost" more={`${SIZE_COST}: ${sizeCostHelp({ terms: input?.cfg })} The order box shows the exact cost before you press.`}>
          {fee !== undefined && spread !== undefined ? <>To open: {pct(spread)} spread + {pct(fee)} fee{input && input.cfg.utilMaxBps > 0n ? `, and a size cost of up to ${pct(input.cfg.utilMaxBps)}` : ""}. To close: no fee, no spread, no size cost. A close fills at the price that is worst for you: the price servers&apos; or the market&apos;s own.</> : "–"}
          <span data-testid="lean-funding-line" className="block text-soft" title="Paid all the time between longs and shorts, so the price stays near the index.">{fundingLine(it.funding, it.position)}</span>
        </Answer>
        <Answer q="Protection" testid="info-protection" more={<>
          {it.record && <Sub>If a position ever owes more than it has, the market&apos;s insurance fund pays first. If losses use it up, the market closes and everyone is settled.</Sub>}
          {input?.book && <Sub><span data-testid="info-others-close">{OTHERS_CLOSE}</span></Sub>}
          {it.smoothed && <Sub>Whether a position is liquidated is checked at the market&apos;s own price, which moves a limited step at a time. A short spike is less likely to close yours, but it can.</Sub>}
        </>}>
          {line !== null ? <>A position can be liquidated once its money is under {pct(line)} of its size.{forced ? ` It is then closed ${pct(forced)} worse than the market's price, or at the token's price if that is worse.` : ""} In a fast move nothing may be left of it.</> : "–"}
        </Answer>
      </dl>
      {ctx && it.record ? <BufferAdd ctx={ctx} wallet={w.publicKey ?? null} market={it.address} balance={acct.tokenBalance} /> : null}
      <details data-testid="info-advanced" className="mt-3 border-t border-line pt-2 text-label text-soft">
        <summary className={`min-h-7 cursor-pointer select-none rounded-[3px] pt-1.5 hover:text-ink pointer-coarse:min-h-10 ${ring}`}>Rules and price source</summary>
        <Facts className="py-1">
          <Fact label="Open interest, long / short" help="What traders hold, in tokens. The vault takes the other side of the difference.">{limits ? `${tokenQtyText(limits.usersLong, per, 3)} / ${tokenQtyText(limits.usersShort, per, 3)}` : "–"}</Fact>
          <Fact label="Margin to open / to keep" help="What a position needs when it is opened, more on a crowded side, and what it needs to stay open.">{it.margins ? `${open === null ? "–" : pct(open)} / ${pct(line!)}` : "–"}</Fact>
        </Facts>
        {limits ? <ul data-testid="lean-limits" className="mt-3 list-disc space-y-1 pl-5">{limitsLines(limits, it.markPrice, per, it.asset ?? "units").map((l) => (input?.book && l === EXIT_WINDOW_TEXT ? CLOSING : l)).map((l) => <li key={l}>{l}</li>)}</ul> : <p className="mt-3">{it.bySeat ? CLOSING : EXIT_WINDOW_TEXT}</p>}
        {priceSourceLine(it) && <p data-testid="lean-price-source" className="mt-3">{priceSourceLine(it)}</p>}
        {/* a pool that failed, or was let in by name, has its own sentence above the chart */}
        {it.tokenPrice && !it.held && !it.oneOwner && <p data-testid="lean-pool-look" className="mt-1">{POOL_LOOK_LINE}</p>}
        {it.smoothed && <p data-testid="lean-smoothing" className="mt-1">{smoothingLine(it) ?? "The market's own price moves a limited step at a time, so a short spike moves it less. It can lag a fast move."}</p>}
        {it.funding.kind === "relay" && <p className="mt-1">{fundingLandedLine(it.funding)}</p>}
        {mine && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {it.relayCfg && <Button size="s" data-testid="lean-update-funding" disabled={busy} onClick={() => void m.updateFunding(it.relayCfg!)}>Update funding</Button>}
            {it.riskCfg && <Button size="s" data-testid="lean-update-limits" disabled={busy} onClick={() => void m.updateLimits(it.riskCfg!)}>Refresh limits</Button>}
            <span>Sent automatically; for you as creator, if they ever fall behind.</span>
            {/* the owner's last press can have been on another market of theirs */}
            {[it.address, it.riskCfg, it.relayCfg].some((x) => x?.toBase58() === m.statusOf) && <ActionStatus status={m.status} tx={m.statusTx} error={m.actionError} testid="lean-market-status" />}
          </div>
        )}
      </details>
      <p className="mt-2 flex flex-wrap items-center gap-3 text-label text-soft">
        <span className="fig">{shortKey(it.address, 6)}</span>
        {it.creator ? <span>created by <Link className="underline" href={`/trader/${it.creator.toBase58()}`}>{shortKey(it.creator)}</Link></span> : null}
        <Link className="underline" href={`/analytics/${it.address.toBase58()}`}>Analytics</Link>
      </p>
    </div>
  );
};
