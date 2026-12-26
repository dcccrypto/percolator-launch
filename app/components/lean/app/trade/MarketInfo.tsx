"use client";

/**
 * Market info, for a trader: how much liquidity, how much can be traded each way, what leverage and when more, how it is protected, what it costs. The raw rules are one tap away.
 * The funding and limit updates are sent by the keeper on its own (relay crank and RiskController crank), so only the market's creator is offered them.
 */
import type { FC, ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, limitsView, withCap, xs, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { marketLeverage } from "@/lib/engine/addons/seat/leverage";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { CLOSING, OTHERS_CLOSE } from "@/lib/engine/addons/seat/words";
import { tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { BufferAdd } from "../../addons/BufferPanel";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import type { useOrderedMarkets } from "../shared";
import { Stat, StatGrid, mono, shortKey, usd } from "../ui";

const pct = (bps: bigint) => `${(Number(bps) / 100).toFixed(2)}%`;
const Answer: FC<{ q: string; testid: string; children: ReactNode }> = ({ q, testid, children }) => (
  <div data-testid={testid}>
    <dt className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-dim)]">{q}</dt>
    <dd className="mt-1 text-[13px] leading-snug text-[var(--text)]">{children}</dd>
  </div>
);
const Sub: FC<{ children: ReactNode }> = ({ children }) => <span className="mt-0.5 block text-[12px] text-[var(--text-secondary)]">{children}</span>;

export const MarketInfo: FC<{ it: MarketItem; m: ReturnType<typeof useOrderedMarkets> }> = ({ it, m }) => {
  const w = useWalletCompat(), acct = useLeanAccount(), ctx = useLeanApp().addons.ctx;
  const busy = m.busy !== null || acct.actions.busy !== null, per = tokensPer(it), input = it.limitsInput ? withCap(it.limitsInput, it.tokenPrice) : null, limits = input && input !== it.limitsInput ? limitsView(input) : it.limits;
  const mine = !!w.publicKey && !!it.creator && w.publicKey.equals(it.creator);
  const worth = (units: bigint) => usd((units * it.markPrice) / 1_000_000n, 0);
  const lever = input ? marketLeverage(input) : null;
  const line = it.margins ? (it.bySeat ? closeLine(it.margins, !!input?.book) : it.margins.mmBps) : null;
  const fee = it.margins?.tradeFeeBps, spread = limits?.spreadBps, forced = it.coreState?.liqFeeBps;
  return (
    <div data-testid="lean-market-info" className="p-4">
      {it.trading && it.trading.stage !== "ready" && <div className="mb-4"><EnableTradingBox walletBalance={acct.tokenBalance} item={it} id={it.address.toBase58().slice(0, 6)} busy={busy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(...x) => void m.enableTrading(...x)} /></div>}
      <dl className="grid gap-4 sm:grid-cols-2">
        <Answer q="Liquidity" testid="info-liquidity">
          {input ? <>{usd(input.lpEquity, 0)} takes the other side of your trades<Sub>More liquidity means more room to trade and, up to a cap, more leverage.</Sub></> : "–"}
        </Answer>
        <Answer q="How much can be traded now" testid="info-room">
          {limits ? <>Buy up to <span style={mono}>{worth(limits.roomBuy)}</span> more · sell up to <span style={mono}>{worth(limits.roomSell)}</span> more<Sub>For all traders together. Your own largest order also depends on your money: the order box shows it.</Sub></> : "–"}
        </Answer>
        <Answer q="Leverage" testid="info-leverage">
          {lever ? <>Up to {xs(lever.x100)}<Sub>{lever.why}</Sub></> : "–"}
        </Answer>
        <Answer q="What it costs" testid="info-cost">
          {fee !== undefined && spread !== undefined ? <>To open: {pct(spread)} spread + {pct(fee)} fee. To close: no fee, no spread.<Sub>The spread grows when your side holds more than half of what the market can take. The order box shows the exact cost before you press.</Sub></> : "–"}
          <span data-testid="lean-funding-line" className="mt-1 block text-[12px] text-[var(--text-secondary)]" title="Paid all the time between longs and shorts, so the price stays near the index.">{fundingLine(it.funding, it.position)}</span>
        </Answer>
        <Answer q="Protection" testid="info-protection">
          {line !== null ? <>A position is closed while its money is still {pct(line)} of its size, before it can owe more than it has.{forced ? ` A position closed this way pays a ${pct(forced)} fee.` : ""}</> : "–"}
          {it.record && <Sub>If one ever does owe more, the market&apos;s loss buffer pays first. If the buffer runs out, the market closes and everyone is settled.</Sub>}
          {input?.book && <Sub><span data-testid="info-others-close">{OTHERS_CLOSE}</span></Sub>}
          {it.smoothed && <Sub>The price used for closing positions moves a limited step at a time, so a short spike cannot close yours.</Sub>}
        </Answer>
      </dl>
      {ctx && it.record ? <BufferAdd ctx={ctx} wallet={w.publicKey ?? null} market={it.address} balance={acct.tokenBalance} /> : null}
      <details data-testid="info-advanced" className="mt-4 border-t border-[var(--border)]/40 pt-3 text-[12px] text-[var(--text-secondary)]">
        <summary className="cursor-pointer select-none text-[var(--text)]">Advanced: rules and price source</summary>
        <div className="mt-3">
          <StatGrid cols={2}>
            <Stat label="Open interest L / S" value={limits ? `${tokenQtyText(limits.usersLong, per, 3)} / ${tokenQtyText(limits.usersShort, per, 3)}` : "–"} hint="What traders hold. The market's liquidity takes the other side of the difference" />
            <Stat label="Margin initial / maint." value={it.margins ? `${(Number(it.margins.imBps) / 100).toFixed(1)}% / ${(Number(line) / 100).toFixed(1)}%` : "–"} hint="What a position needs when it is opened, and what it needs to stay open" />
          </StatGrid>
        </div>
        {limits ? <ul data-testid="lean-limits" className="mt-3 list-disc space-y-1 pl-5">{limitsLines(limits, it.markPrice, per, it.asset ?? "units").map((l) => (input?.book && l === EXIT_WINDOW_TEXT ? CLOSING : l)).map((l) => <li key={l}>{l}</li>)}</ul> : <p className="mt-3">{it.bySeat ? CLOSING : EXIT_WINDOW_TEXT}</p>}
        {priceSourceLine(it) && <p data-testid="lean-price-source" className="mt-3">{priceSourceLine(it)}</p>}
        {it.smoothed && <p data-testid="lean-smoothing" className="mt-1">{smoothingLine(it) ?? "Long-tail class: the mark follows a smoothed price (it moves at most a set step per update) so a short spike cannot liquidate you."}</p>}
        {it.funding.kind === "relay" && <p className="mt-1">{fundingLandedLine(it.funding)}</p>}
        {mine && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {it.relayCfg && <Button size="sm" variant="secondary" data-testid="lean-update-funding" disabled={busy} onClick={() => void m.updateFunding(it.relayCfg!)}>Update funding</Button>}
            {it.riskCfg && <Button size="sm" variant="secondary" data-testid="lean-update-limits" disabled={busy} onClick={() => void m.updateLimits(it.riskCfg!)}>Refresh limits</Button>}
            <span>Sent automatically; for you as creator, if they ever fall behind.</span>
          </div>
        )}
      </details>
      <p className="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
        <span style={mono}>{shortKey(it.address, 6)}</span>
        {it.creator ? <span>created by <Link className="underline" href={`/trader/${it.creator.toBase58()}`}>{shortKey(it.creator)}</Link></span> : null}
        <Link className="underline" href={`/analytics/${it.address.toBase58()}`}>Analytics</Link>
      </p>
    </div>
  );
};
