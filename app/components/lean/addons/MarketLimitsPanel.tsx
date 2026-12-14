"use client";

/** Market limits: the real funding rate (what longs and shorts pay) and the leverage and room this market allows right now. Reads only; two keeper-style buttons. */
import { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fundingLine } from "@/lib/engine/addons/views/funding";
import { limitsLines } from "@/lib/engine/addons/views/limits";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";

export const MarketLimitsCard: FC<{ item: MarketItem; busy: boolean; connected: boolean; onUpdateFunding?: (k: PublicKey) => void; onUpdateLimits?: (k: PublicKey) => void }> = ({ item, busy, connected, onUpdateFunding, onUpdateLimits }) => {
  const id = item.address.toBase58().slice(0, 6);
  return (
    <section data-testid={`limits-${id}`} className={box}>
      <h3 className="text-[15px] font-semibold">{item.label}</h3>
      <p data-testid={`funding-${id}`} data-kind={item.funding.kind} className="text-[13px]">{fundingLine(item.funding, item.position)}</p>
      {item.funding.kind === "relay" && item.funding.next.tooSoon && <p className="text-[12px] text-[var(--text-muted)]">The next funding update is not due yet.</p>}
      {item.limits && (
        <ul data-testid={`leverage-${id}`} className="mt-2 list-disc pl-5 text-[13px]">
          {limitsLines(item.limits, item.markPrice).map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {item.relayCfg && onUpdateFunding && <button data-testid={`update-funding-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateFunding(item.relayCfg!)}>Update funding</button>}
        {item.riskCfg && onUpdateLimits && <button data-testid={`update-limits-${id}`} className={btn} disabled={!connected || busy} onClick={() => onUpdateLimits(item.riskCfg!)}>Refresh limits</button>}
      </div>
    </section>
  );
};

export const MarketLimitsList: FC<{ data: Pick<MarketLimitsData, "items" | "error" | "status" | "actionError" | "busy" | "updateFunding" | "updateLimits">; connected: boolean }> = ({ data, connected }) => {
  if (data.error && !data.items) return <div data-testid="limits-unavailable" className={box}>{data.error}</div>;
  if (!data.items) return <div data-testid="limits-loading" className={box}>Loading market limits…</div>;
  return (
    <div data-testid="limits-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Market limits</h2>
      {(data.actionError || data.status) && <div data-testid="limits-status" data-kind={data.actionError ? "error" : "ok"} className={box} role="status">{data.actionError ?? data.status}</div>}
      {data.items.length === 0 && <p className="text-[13px]">No market to show yet.</p>}
      {data.items.map((it) => <MarketLimitsCard key={it.address.toBase58()} item={it} busy={data.busy !== null} connected={connected} onUpdateFunding={(k) => void data.updateFunding(k)} onUpdateLimits={(k) => void data.updateLimits(k)} />)}
    </div>
  );
};

export const MarketLimitsPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = useMarketLimits(ctx, wallet.publicKey);
  return <MarketLimitsList data={data} connected={!!wallet.publicKey} />;
};
