"use client";

/** Market limits: the real funding rate (what longs and shorts pay) and the leverage and room this market allows right now. Reads only; two keeper-style buttons. */
import { CloseAnswerBox } from "@/components/lean/CloseAnswerBox";
import { isMarketStale, staleLine } from "@/lib/engine/addons/views/market-stale";
import { FC, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { defaultDials, validateEnable, stageLine, LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE, tradeBlockReason, DEFAULT_LP_DEPOSIT, RX_DEPOSIT, lTierOf, type EnableArgs } from "@/lib/engine/addons/views/enable";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { tradeGate, defaultOrderSize, type RcQuote } from "@/lib/engine/addons/views/quote";
import { groupMarkets, marketRank, startsOpen, marketSummary } from "@/lib/engine/addons/views/market-order";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { beforeDepositLines, freshMarginMarket } from "@/lib/engine/addons/views/lp-withdraw";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { MarketNotes } from "./UserTokenNotes";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";

const box = "rounded-sm border border-[var(--border)] p-4";
const field = "min-h-10 w-28 rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";

/** The creator's setup of a launcher market: two approvals (risk controller; settlement accounts and liquidity), resumable from where the chain is. */
export const EnableTradingBox: FC<{ item: MarketItem; id: string; busy: boolean; connected: boolean; wallet: PublicKey | null | undefined; onEnable?: (a: EnableArgs, settle: Settle) => void }> = ({ item, id, busy, connected, wallet, onEnable }) => {
  const t = item.trading!, m = item.margins;
  const isCreator = !!wallet && !!item.creator && wallet.equals(item.creator);
  // an unclear answer keeps the amount: the opening works once per market, whatever is pressed
  const of = item.address.toBase58(), lpBox = useTypedAmount(`open-lp:${of}`, "", true), spreadBox = useTypedAmount(`open-spread:${of}`), levBox = useTypedAmount(`open-lev:${of}`);
  const lp = lpBox.text ?? formatUnits(DEFAULT_LP_DEPOSIT, 6, 6);
  const spread = spreadBox.text ?? (m ? formatUnits(defaultDials(m, item.creator ?? wallet!).spreadBps, 2, 2) : "0.2");
  const lev = levBox.text ?? (m ? String(Number(lTierOf(m.imBps) < 1000n ? lTierOf(m.imBps) : 1000n) / 100) : "10");
  if (t.stage === "ready") return <p data-testid={`enable-state-${id}`} className="text-[13px]">{stageLine(t)}</p>;
  const lpAmount = parseUnits(lp, 6), spreadBps = parseUnits(spread, 2), levX100 = parseUnits(lev, 2);
  const refusals: { name: string; text: string }[] = [];
  if (isCreator && m) {
    if (lpAmount === null) refusals.push({ name: "lpAmountInvalid", text: "Liquidity must be a number of USDC (up to 6 decimals)." });
    if (spreadBps === null) refusals.push({ name: "spreadInvalid", text: "The spread must be a percentage with at most 2 decimals, for example 0.2." });
    if (levX100 === null) refusals.push({ name: "leverageInvalid", text: "The top leverage must be a number (up to 2 decimals)." });
    if (lpAmount !== null && spreadBps !== null && levX100 !== null) {
      refusals.push(...validateEnable({ market: m, dials: defaultDials(m, item.creator!, { spreadBps, maxLevX100: levX100 }), lpAmount, walletBalance: 2n ** 63n }));
    }
  }
  const canSend = !LP_DEPOSIT_PAUSED && isCreator && connected && !busy && !lpBox.resting && !!onEnable && !!m && refusals.length === 0;
  return (
    <div data-testid={`enable-${id}`} data-stage={t.stage} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <p data-testid={`enable-state-${id}`} className="text-[13px] font-medium">{stageLine(t)}</p>
      {!isCreator && <p data-testid={`enable-creator-only-${id}`} className="text-[12px] text-[var(--text-muted)]">Its creator can open it{LP_DEPOSIT_PAUSED ? "; that is paused for now" : ""}.</p>}
      {isCreator && LP_DEPOSIT_PAUSED && <p data-testid={`enable-paused-${id}`} className="mt-2 text-[12px] text-[var(--text-muted)]">{LP_DEPOSIT_PAUSED_LINE}</p>}
      {isCreator && m && !LP_DEPOSIT_PAUSED && (
        <div data-testid={`enable-form-${id}`} className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[12px]">Liquidity (USDC)<input data-testid={`enable-lp-${id}`} className={field} inputMode="decimal" value={lp} readOnly={lpBox.locked} onChange={(e) => lpBox.type(e.target.value)} /></label>
            <button data-testid={`enable-submit-${id}`} className={btn} disabled={!canSend} title={`Adds your liquidity plus ${formatUnits(2n * RX_DEPOSIT, 6, 2)} USDC for the market's settlement accounts, and opens the market.`}
              onClick={() => canSend && onEnable!({ market: item.address, creator: item.creator!, record: item.record ?? null, lpAmount: lpAmount!, spreadBps: spreadBps!, maxLevX100: levX100! }, lpBox.sending(lp))}>Finish opening</button>
          </div>
          <p data-testid={`enable-cost-${id}`} className="text-[12px] text-[var(--text-muted)]">Plus {formatUnits(2n * RX_DEPOSIT, 6, 2)} USDC for the market&apos;s settlement accounts; part of that always stays in the market.</p>
          <BoxNote boxes={[lpBox]} busy={busy} testid={`enable-wait-${id}`} />
          <p data-testid={`enable-lock-${id}`} className="text-[12px]">You cannot take liquidity out while anyone has an open position here. There is no time limit.</p>
          <details className="text-[12px] text-[var(--text-muted)]">
            <summary className="cursor-pointer select-none">Options and withdrawal rules</summary>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="text-[12px]">Spread (%)<input data-testid={`enable-spread-${id}`} className={field} inputMode="decimal" value={spread} readOnly={lpBox.locked} onChange={(e) => spreadBox.type(e.target.value)} /></label>
              <label className="text-[12px]">Top leverage (x)<input data-testid={`enable-lev-${id}`} className={field} inputMode="decimal" value={lev} readOnly={lpBox.locked} onChange={(e) => levBox.type(e.target.value)} /></label>
            </div>
            <div data-testid={`enable-withdraw-rules-${id}`} className="mt-2 flex flex-col gap-1">
              {beforeDepositLines(m.minMm !== undefined && m.markPrice !== undefined ? freshMarginMarket({ markPrice: m.markPrice, imBps: m.imBps, tradeFeeBps: m.tradeFeeBps, minMm: m.minMm }) : null).map((l, i) => <p key={i}>{l}</p>)}
              <p data-testid={`enable-exit-window-${id}`}>{EXIT_WINDOW_TEXT}</p>
            </div>
          </details>
          {refusals.length > 0 && <ul data-testid={`enable-refusals-${id}`} className="list-disc pl-5 text-[12px] text-[var(--danger,#c0392b)]">{refusals.map((r) => <li key={r.name} data-refusal={r.name}>{r.text}</li>)}</ul>}
        </div>
      )}
    </div>
  );
};

export const MarketLimitsCard: FC<{ item: MarketItem; busy: boolean; connected: boolean; onUpdateFunding?: (k: PublicKey) => void; onUpdateLimits?: (k: PublicKey) => void; onTrade?: (k: PublicKey, buys: boolean, qty: bigint, limitPx: bigint | undefined, settle: Settle) => void; onClose?: (k: PublicKey) => void; wallet?: PublicKey | null; onEnable?: (a: EnableArgs, settle: Settle) => void; defaultOpen?: boolean }> = ({ item, busy, connected, onUpdateFunding, onUpdateLimits, onTrade, onClose, wallet, onEnable, defaultOpen = true }) => {
  const id = item.address.toBase58().slice(0, 6);
  // until the user types, the size follows the market's room (about 10 % of the most it takes); the old fixed "1" was a refused order on a small market
  const sizeBox = useTypedAmount(`card-order:${item.address.toBase58()}`);
  const [open, setOpen] = useState(defaultOpen);
  const size = sizeBox.text ?? defaultOrderSize(item.limitsInput);
  const qty = parseUnits(size, 6);
  const blocked = tradeBlockReason(item.trading);
  const buyGate = tradeGate(item.limitsInput, true, qty, item.walletUnknown, !!item.riskCfg && !!item.position, !!item.halted, openBlockLine(item)), sellGate = tradeGate(item.limitsInput, false, qty, item.walletUnknown, !!item.riskCfg && !!item.position, !!item.halted, openBlockLine(item));
  const buyQuote = buyGate.quote, sellQuote = sellGate.quote;
  // an order that opens needs a quote (a limit); one that is sure to reduce goes without. Nothing else is sent.
  const noBuy = !!buyGate.block, noSell = !!sellGate.block;
  const priceText = (atoms: bigint) => formatUnits(atoms, 6, 4);
  // the limit sent is the one shown; only a reduction goes without a limit, any other order with no quote is blocked (tradeGate)
  const trade = (buys: boolean, q: RcQuote | null) => onTrade!(item.riskCfg!, buys, qty!, q?.limitPx, sizeBox.sending(size));
  if (!open) {
    return (
      <section data-testid={`limits-${id}`} data-open="false" className={box}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p data-testid={`limits-summary-${id}`} className="text-[13px]">{marketSummary(item)}</p>
          <button data-testid={`limits-toggle-${id}`} aria-expanded="false" className={btn} onClick={() => setOpen(true)}>Show details</button>
        </div>
      </section>
    );
  }
  return (
    <section data-testid={`limits-${id}`} data-open="true" className={box}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold">{item.label}</h3>
        {!defaultOpen && <button data-testid={`limits-toggle-${id}`} aria-expanded="true" className={btn} onClick={() => setOpen(false)}>Hide details</button>}
      </div>
      <MarketNotes it={item} />
      <p data-testid={`funding-${id}`} data-kind={item.funding.kind} className="text-[13px]">{fundingLine(item.funding, item.position)}</p>
      {item.funding.kind === "relay" && <p data-testid={`funding-landed-${id}`} data-landed={item.funding.crankCount.toString()} data-sent-e6={item.funding.scale === 1n ? item.funding.cumFundE6.toString() : undefined} className="text-[12px] text-[var(--text-muted)]">{fundingLandedLine(item.funding)}</p>}
      {item.funding.kind === "relay" && item.funding.next.hold && <p className="text-[12px] text-[var(--text-muted)]">The next funding update would be held (nothing sent) until it is due.</p>}
      {item.limits && (
        <ul data-testid={`leverage-${id}`} className="mt-2 list-disc pl-5 text-[13px]">
          {limitsLines(item.limits, item.markPrice).map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      {item.riskCfgWarning && (
        <div data-testid={`risk-cfg-warning-${id}`} role="alert" className="mt-2 rounded-sm border border-[var(--border)] p-3 text-[13px]">
          <p className="font-medium">{item.riskCfgWarning}</p>
          {!!item.riskCfgOthers?.length && (
            <ul data-testid={`risk-cfg-others-${id}`} className="mt-1 list-disc pl-5 text-[12px] text-[var(--text-muted)]">
              {item.riskCfgOthers.map((o) => <li key={o.address.toBase58()}>Not used: {o.address.toBase58().slice(0, 4)}…{o.address.toBase58().slice(-4)} (set up by {o.lpAuth.toBase58().slice(0, 4)}…{o.lpAuth.toBase58().slice(-4)})</li>)}
            </ul>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {item.relayCfg && onUpdateFunding && <button data-testid={`update-funding-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateFunding(item.relayCfg!)}>Update funding</button>}
        {item.riskCfg && onUpdateLimits && <button data-testid={`update-limits-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateLimits(item.riskCfg!)}>Refresh limits</button>}
      </div>
      {item.trading && <EnableTradingBox item={item} id={id} busy={busy} connected={connected} wallet={wallet} onEnable={onEnable} />}
      {(item.riskCfg || item.trading) && onTrade && onClose && (
        <div data-testid={`trade-${id}`} className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Size<input data-testid={`trade-size-${id}`} className={field} inputMode="decimal" value={size} readOnly={sizeBox.locked} onChange={(e) => sizeBox.type(e.target.value)} /></label>
          <button data-testid={`trade-buy-${id}`} className={btn} disabled={!connected || busy || !!blocked || noBuy || !item.riskCfg || sizeBox.resting || !qty || qty <= 0n} onClick={() => trade(true, buyQuote)}>Buy</button>
          <button data-testid={`trade-sell-${id}`} className={btn} disabled={!connected || busy || !!blocked || noSell || !item.riskCfg || sizeBox.resting || !qty || qty <= 0n} onClick={() => trade(false, sellQuote)}>Sell</button>
          <button data-testid={`trade-close-${id}`} className={btn} disabled={!connected || busy || !item.riskCfg || !item.position} onClick={() => onClose(item.riskCfg!)}>Close position</button>
          <div className="basis-full"><BoxNote boxes={[sizeBox]} busy={busy} testid={`trade-wait-${id}`} /></div>
          {buyQuote && <p data-testid={`trade-quote-buy-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">Buy: expected price about {priceText(buyQuote.px)}; refused if it fills above {priceText(buyQuote.limitPx)}.</p>}
          {sellQuote && <p data-testid={`trade-quote-sell-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">Sell: expected price about {priceText(sellQuote.px)}; refused if it fills below {priceText(sellQuote.limitPx)}.</p>}
          {!blocked && (buyGate.block || sellGate.block) && <p data-testid={`trade-no-quote-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">{buyGate.block === sellGate.block ? buyGate.block : [buyGate.block && `Buy: ${buyGate.block}`, sellGate.block && `Sell: ${sellGate.block}`].filter(Boolean).join(" ")}</p>}
          {blocked && <p data-testid={`trade-blocked-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">{blocked}</p>}
          <p data-testid={`exit-window-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">{isMarketStale(item) ? staleLine(item) : EXIT_WINDOW_TEXT}</p>
        </div>
      )}
    </section>
  );
};

export const MarketLimitsList: FC<{ data: Pick<MarketLimitsData, "items" | "error" | "status" | "actionError" | "busy" | "updateFunding" | "updateLimits" | "trade" | "closePosition" | "closeAnswer"> & { enableTrading?: MarketLimitsData["enableTrading"] }; connected: boolean; wallet?: PublicKey | null }> = ({ data, connected, wallet }) => {
  // null = the user has not touched the Ended disclosure; once they do, their choice stands across data refreshes
  const [endedChoice, setEndedChoice] = useState<boolean | null>(null);
  if (data.error && !data.items) return <div data-testid="limits-unavailable" className={box}>{data.error}</div>;
  if (!data.items) return <div data-testid="limits-loading" className={box}>Loading market limits…</div>;
  const groups = groupMarkets(data.items, wallet);
  const card = (it: MarketItem, i: number) => <MarketLimitsCard key={it.address.toBase58()} item={it} defaultOpen={startsOpen(it, i, wallet)} busy={data.busy !== null} connected={connected} onUpdateFunding={(k) => void data.updateFunding(k)} onUpdateLimits={(k) => void data.updateLimits(k)} onTrade={(...a) => void data.trade(...a)} onClose={(k) => void data.closePosition(k)} wallet={wallet} onEnable={data.enableTrading ? (...a) => void data.enableTrading!(...a) : undefined} />;
  // the first card of the list opens (a live one, else the first not-trading-yet one); the rest and all ended cards open only for the wallet's own / position markets (index 1 = never "first")
  const endedHeld = groups.ended.some((it) => marketRank(it, wallet) < 2);
  return (
    <div data-testid="limits-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Markets you can trade</h2>
      {(data.actionError || data.status) && <div data-testid="limits-status" data-kind={data.actionError ? "error" : "ok"} className={box} role="status">{data.actionError ?? data.status}</div>}
      <CloseAnswerBox m={data} busy={data.busy !== null} />
      {data.items.length === 0 && <p className="text-[13px]">No market to show yet.</p>}
      {data.items.length > 0 && groups.live.length === 0 && <p data-testid="limits-none-live" className="text-[13px]">No market is open for trading right now.</p>}
      <div data-testid="limits-group-live" className="flex flex-col gap-3">{groups.live.map((it, i) => card(it, i))}</div>
      {groups.pending.length > 0 && (
        <div data-testid="limits-group-pending" className="flex flex-col gap-3">
          <h3 className="text-[14px] font-semibold">Not trading yet ({groups.pending.length})</h3>
          {groups.pending.map((it, i) => card(it, groups.live.length + i))}
        </div>
      )}
      {groups.ended.length > 0 && (
        <details data-testid="limits-group-ended" open={endedChoice ?? endedHeld}>
          <summary data-testid="limits-ended-toggle" className="cursor-pointer text-[14px] font-semibold" onClick={(e) => { e.preventDefault(); setEndedChoice(!(endedChoice ?? endedHeld)); }}>Ended markets ({groups.ended.length})</summary>
          <div className="mt-3 flex flex-col gap-3">{groups.ended.map((it) => card(it, 1))}</div>
        </details>
      )}
    </div>
  );
};

export const MarketLimitsPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = useMarketLimits(ctx, wallet.publicKey);
  return <MarketLimitsList data={data} connected={!!wallet.publicKey} wallet={wallet.publicKey} />;
};
