"use client";

/** Market limits: the real funding rate (what longs and shorts pay) and the leverage and room this market allows right now. Reads only; two keeper-style buttons. */
import { FC, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fundingLine, fundingLandedLine } from "@/lib/engine/addons/views/funding";
import { limitsLines, EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { parseUnits } from "@/lib/engine/units";

const box = "rounded-sm border border-[var(--border)] p-4";
const field = "min-h-10 w-28 rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";

export const MarketLimitsCard: FC<{ item: MarketItem; busy: boolean; connected: boolean; onUpdateFunding?: (k: PublicKey) => void; onUpdateLimits?: (k: PublicKey) => void; onTrade?: (k: PublicKey, buys: boolean, qty: bigint) => void; onClose?: (k: PublicKey) => void }> = ({ item, busy, connected, onUpdateFunding, onUpdateLimits, onTrade, onClose }) => {
  const id = item.address.toBase58().slice(0, 6);
  const [size, setSize] = useState("1");
  const qty = parseUnits(size, 6);
  return (
    <section data-testid={`limits-${id}`} className={box}>
      <h3 className="text-[15px] font-semibold">{item.label}</h3>
      <p data-testid={`funding-${id}`} data-kind={item.funding.kind} className="text-[13px]">{fundingLine(item.funding, item.position)}</p>
      {item.funding.kind === "relay" && <p data-testid={`funding-landed-${id}`} data-landed={item.funding.crankCount.toString()} data-sent-e6={item.funding.cumFundE6.toString()} className="text-[12px] text-[var(--text-muted)]">{fundingLandedLine(item.funding)}</p>}
      {item.funding.kind === "relay" && item.funding.next.hold && <p className="text-[12px] text-[var(--text-muted)]">The next funding update would be held (nothing sent) until it is due.</p>}
      {item.limits && (
        <ul data-testid={`leverage-${id}`} className="mt-2 list-disc pl-5 text-[13px]">
          {limitsLines(item.limits, item.markPrice).map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {item.relayCfg && onUpdateFunding && <button data-testid={`update-funding-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateFunding(item.relayCfg!)}>Update funding</button>}
        {item.riskCfg && onUpdateLimits && <button data-testid={`update-limits-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateLimits(item.riskCfg!)}>Refresh limits</button>}
      </div>
      {item.riskCfg && onTrade && onClose && (
        <div data-testid={`trade-${id}`} className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Size<input data-testid={`trade-size-${id}`} className={field} inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} /></label>
          <button data-testid={`trade-buy-${id}`} className={btn} disabled={!connected || busy || !qty || qty <= 0n} onClick={() => onTrade(item.riskCfg!, true, qty!)}>Buy</button>
          <button data-testid={`trade-sell-${id}`} className={btn} disabled={!connected || busy || !qty || qty <= 0n} onClick={() => onTrade(item.riskCfg!, false, qty!)}>Sell</button>
          <button data-testid={`trade-close-${id}`} className={btn} disabled={!connected || busy || !item.position} onClick={() => onClose(item.riskCfg!)}>Close position</button>
          <p data-testid={`exit-window-${id}`} className="basis-full text-[12px] text-[var(--text-muted)]">{EXIT_WINDOW_TEXT}</p>
        </div>
      )}
    </section>
  );
};

export const MarketLimitsList: FC<{ data: Pick<MarketLimitsData, "items" | "error" | "status" | "actionError" | "busy" | "updateFunding" | "updateLimits" | "trade" | "closePosition">; connected: boolean }> = ({ data, connected }) => {
  if (data.error && !data.items) return <div data-testid="limits-unavailable" className={box}>{data.error}</div>;
  if (!data.items) return <div data-testid="limits-loading" className={box}>Loading market limits…</div>;
  return (
    <div data-testid="limits-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Market limits</h2>
      {(data.actionError || data.status) && <div data-testid="limits-status" data-kind={data.actionError ? "error" : "ok"} className={box} role="status">{data.actionError ?? data.status}</div>}
      {data.items.length === 0 && <p className="text-[13px]">No market to show yet.</p>}
      {data.items.map((it) => <MarketLimitsCard key={it.address.toBase58()} item={it} busy={data.busy !== null} connected={connected} onUpdateFunding={(k) => void data.updateFunding(k)} onUpdateLimits={(k) => void data.updateLimits(k)} onTrade={(k, b, q) => void data.trade(k, b, q)} onClose={(k) => void data.closePosition(k)} />)}
    </div>
  );
};

export const MarketLimitsPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = useMarketLimits(ctx, wallet.publicKey);
  return <MarketLimitsList data={data} connected={!!wallet.publicKey} />;
};
