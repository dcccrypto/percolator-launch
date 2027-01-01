"use client";

/**
 * Market info, for a trader: first the five answers (MarketAnswers): can I get in, what does it cost, how much can I lose, can I get out, who is behind it. All the rest, with every rule, stands
 * behind one "Details". Each fact is said once: what the answers say is not in the figures again.
 * The funding and limit updates are sent by the keeper on its own (relay crank and RiskController crank), so only the market's creator is offered them.
 */
import type { FC, ReactNode } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, limitsView, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { CLOSING, OTHERS_CLOSE } from "@/lib/engine/addons/seat/words";
import { tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { POOL_LOOK_LINE } from "@/lib/engine/addons/views/user-price";
import { isOver } from "@/lib/engine/addons/views/market-order";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { BufferAdd } from "../../addons/BufferPanel";
import { othersMarket } from "@/lib/engine/addons/views/opening-stake";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import type { useOrderedMarkets } from "../shared";
import { withinCore } from "../../addons/seat-ticket/pool";
import { Button, Fact, Facts, Icon, ring } from "../../kit";
import { MarketAddresses } from "./MarketAddresses";
import { MarketAnswers } from "./MarketAnswers";
import { MarketFigures } from "./MarketFigures";
import { answersOf, inputOf, leverX } from "./market-answers";
import { ActionStatus, usd } from "../ui";

export const pct = (bps: bigint) => `${(Number(bps) / 100).toFixed(2)}%`;
/** one subject behind "Details": its name and all of what there is to say about it */
const Part: FC<{ name: string; testid?: string; children: ReactNode }> = ({ name, testid, children }) => (
  <section data-testid={testid} className="mt-3 text-soft"><h3 className="font-medium text-ink">{name}</h3><div className="mt-0.5 space-y-1">{children}</div></section>
);

export const MarketInfo: FC<{ it: MarketItem; m: ReturnType<typeof useOrderedMarkets> }> = ({ it, m }) => {
  const w = useWalletCompat(), acct = useLeanAccount(), ctx = useLeanApp().addons.ctx;
  const busy = m.busy !== null, per = tokensPer(it), input = inputOf(it), raw = input && input !== it.limitsInput ? limitsView(input) : it.limits, limits = raw && withinCore(raw, it);
  const mine = !!w.publicKey && !!it.creator && w.publicKey.equals(it.creator);
  const answers = answersOf(it);
  const line = closeLineOf(it);
  /** what an opening needs at the leverage in force (the program refuses less, 1025), and a market whose vault is not read says nothing */ const open = limits?.baseImrBps ?? (it.bySeat ? null : it.margins?.imBps ?? null);
  const fee = it.margins?.tradeFeeBps, spread = limits?.spreadBps, forced = it.bySeat ? it.coreState?.liqFeeBps : undefined; // only the pool's program closes at a price of its own (op 22); Core takes over at the mark
  return (
    <div data-testid="lean-market-info" className="p-4 text-body max-md:py-2.5">
      {it.trading && it.trading.stage !== "ready" && !isOver(it) && <div className="mb-4"><EnableTradingBox ctx={ctx} walletBalance={acct.tokenBalance} item={it} id={it.address.toBase58().slice(0, 6)} busy={busy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(...x) => void m.enableTrading(...x)} status={m.status} /></div>}
      <MarketAnswers it={it} a={answers} />
      <details data-testid="info-advanced" className="group mt-1 border-t border-line pt-1">
        <summary data-testid="info-details" className={`flex min-h-8 cursor-pointer select-none list-none items-center gap-1 rounded-[3px] font-medium text-act pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90" />Details</summary>
        <div className="mt-1.5"><MarketFigures it={it} /></div>
        <Part name="Cost" testid="info-cost">
          <p>{fee !== undefined && spread !== undefined ? <>To open: {pct(spread)} spread + {pct(fee)} fee{input && input.cfg.utilMaxBps > 0n ? `, a size cost of up to ${pct(input.cfg.utilMaxBps)}` : ""}, plus any gap between live and market price. To close: no fee, no spread, no size cost. A close fills at the price that is worst for you: the price servers&apos; or the market&apos;s own.</> : "–"}</p>
          {answers.example && answers.leverX100 ? <p>What opening costs comes out of the money you put in: {usd(answers.example.money, 0)} at {leverX(answers.leverX100)} holds a little less than {usd((answers.example.money * answers.leverX100) / 100n, 0)}.</p> : null}
          <p>{`${SIZE_COST}: ${sizeCostHelp({ terms: input?.cfg })}${it.bySeat ? " The price is made after you press, so the order box cannot show the exact cost." : ""}`}</p>
        </Part>
        <Part name="When a position is closed for you" testid="info-protection">
          <p>{line !== null ? <>A position can be liquidated once its money is under {pct(line)} of its size.{forced ? ` It is then closed ${pct(forced)} worse than the market's price, or at the token's price if that is worse.` : ""} In a fast move nothing may be left of it.</> : "–"}</p>
          {it.smoothed && <p>Whether a position is liquidated is checked at the market&apos;s own price, which moves a limited step at a time. A short spike is less likely to close yours, but it can.</p>}
          {input?.book && <p data-testid="info-others-close">{OTHERS_CLOSE}</p>}
          {it.record && <p>If a position ever owes more than it has, the market&apos;s insurance fund pays, and positions on the other side can be made smaller in the same step. If losses use it up, the market closes and everyone is settled.</p>}
        </Part>
        <Part name="Winning and the vault" testid="info-vault">
          <p>A gain is paid from what this market holds. It can wait until the losing side has paid, and may not be paid in full.</p>
          <p>Anyone can create a market. The creator&apos;s vault earns the spread and loses when traders win.{it.bySeat && !answers.ended ? " While the market is running, the creator cannot take it out as long as someone holds a position opened from the order box." : null}</p>
        </Part>
        {answers.leverWhy ? <Part name="Leverage" testid="info-leverage"><p>{answers.leverWhy} A larger vault means more room to trade and more leverage, both only up to the market&apos;s limit and what the token&apos;s own pools allow. Your own largest order also depends on your money: the order box shows it.</p></Part> : null}
        <h3 className="mt-3 font-medium text-ink">Rules and price source</h3>
        <div className="text-soft">
        <Facts className="py-1">
          <Fact label="Open interest, long / short" help="What traders hold, in tokens. The vault takes the other side of the difference.">{limits ? `${tokenQtyText(limits.usersLong, per, 3)} / ${tokenQtyText(limits.usersShort, per, 3)}` : "–"}</Fact>
          <Fact label="Margin to open / to keep" help="What a position needs when it is opened, more on a crowded side, and what it needs to stay open.">{it.margins ? `${open === null ? "–" : pct(open)} / ${pct(line!)}` : "–"}</Fact>
        </Facts>
        {limits ? <ul data-testid="lean-limits" className="mt-3 list-disc space-y-1 pl-5">{limitsLines(limits, it.markPrice, per, it.asset ?? "units").filter((l) => !(answers.shut && l.startsWith("Room left"))).map((l) => (input?.book && l === EXIT_WINDOW_TEXT ? CLOSING : l)).map((l) => <li key={l}>{l}</li>)}</ul> : <p className="mt-3">{it.bySeat ? CLOSING : EXIT_WINDOW_TEXT}</p>}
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
        </div>
        {ctx && it.record ? <BufferAdd ctx={ctx} wallet={w.publicKey ?? null} market={it.address} balance={acct.tokenBalance} over={isOver(it)} others={othersMarket(w.publicKey ?? null, it.creator, it.lpAuth ?? it.trading?.lpAuth)} /> : null}
        <MarketAddresses it={it} />
      </details>
    </div>
  );
};
