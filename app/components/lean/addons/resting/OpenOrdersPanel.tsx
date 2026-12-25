"use client";

/** The "Orders (n)" tab: every stop loss, take profit and limit order of this account, what became of each, and the way to cancel. Desktop is a table, below sm each order is a card. */
import { useState, type FC } from "react";
import { Button } from "@/components/ui/Button";
import { Notice, mono, price, qty, tdCls, thCls } from "@/components/lean/app/ui";
import type { RestingView, Said } from "@/hooks/lean/addons/useResting";
import type { Shown } from "@/lib/engine/addons/seat/resting";
import { HowThisWorks, KIND_NAME, ServersAwayNote, StopNote } from "./notes";

const mobCell = "max-sm:block max-sm:p-0! max-sm:text-left! max-sm:before:mb-0.5 max-sm:before:block max-sm:before:text-[10px] max-sm:before:uppercase max-sm:before:tracking-wide max-sm:before:text-[var(--text-dim)] max-sm:before:content-[attr(data-label)]";
const TONE: Record<Shown["tone"], string> = { live: "var(--text)", busy: "var(--warning)", done: "var(--long)", off: "var(--text-secondary)" };
const tap = "max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11";

export const OrderRow: FC<{ o: Shown; rest: RestingView; asset: string; mine: boolean }> = ({ o, rest, asset, mine }) => {
  const note = rest.notes[o.id], cancelling = rest.busy === `cancel:${o.id}`, off = rest.busy !== null;
  const name = KIND_NAME[o.kind], isLimit = o.kind === "limit" || o.kind === "order";
  const where = isLimit ? price(o.worst) : `${o.above ? "≥" : "≤"} ${price(o.trigger)}`;
  return (
    <tr role="row" data-testid="rest-row" data-id={o.id} data-kind={o.kind} data-tone={o.tone} data-held={o.held} className="border-t border-[var(--border)] align-top max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:gap-y-2 max-sm:px-4 max-sm:py-3">
      <td role="cell" data-label="Order" className={`${tdCls} ${mobCell}`}><span data-testid="rest-kind" className="font-medium text-[var(--text)]">{name}</span><div className="text-[11px]" style={{ color: o.buys ? "var(--long)" : "var(--short)" }}>{o.buys ? "Buy" : "Sell"}</div></td>
      <td role="cell" data-label="Size" className={`${tdCls} text-right ${mobCell}`} style={mono}>{o.qty === "all" ? "All" : `${qty(o.qty)} ${asset}`.trim()}</td>
      <td role="cell" data-label={isLimit ? "Limit" : "Trigger"} className={`${tdCls} text-right ${mobCell}`} style={mono} data-testid="rest-where">{where}</td>
      <td role="cell" data-label={o.buys ? "Pays at most" : "Gets at least"} className={`${tdCls} text-right ${mobCell}`} style={mono} data-testid="rest-worst">{isLimit ? "–" : price(o.worst)}</td>
      <td role="cell" data-label="State" className={`${tdCls} ${mobCell} max-sm:col-span-2`}>
        <div data-testid="rest-state" className="text-[12px] leading-snug" style={{ color: TONE[o.tone] }}>{o.text}</div>
        {(o.kind === "stop") && o.tone !== "off" && o.tone !== "done" && <div className="mt-1"><StopNote testid="rest-row-stop-note" /></div>}
        {note && <div data-testid="rest-cancel-note" role="status" className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">{note}</div>}
      </td>
      <td role="cell" data-label="Held by" className={`${tdCls} text-right ${mobCell}`} style={mono} data-testid="rest-held" title="How many of the 3 price servers hold this order. Two are needed to fire it.">{o.held}/3</td>
      <td role="cell" className={`${tdCls} text-right ${mobCell} max-sm:before:hidden`}>
        {o.cancellable ? (
          <span className="inline-flex flex-wrap justify-end gap-2 max-sm:justify-start">
            <Button size="sm" variant="secondary" className={tap} data-testid="rest-cancel" disabled={off} loading={cancelling} onClick={() => void rest.cancel(o.id)}>{note && !cancelling ? "Cancel again" : "Cancel"}</Button>
            {note && !cancelling && <Button size="sm" variant="secondary" className={tap} data-testid="rest-cancel-chain" disabled={off} loading={rest.busy === "wallet"} onClick={() => void rest.cancelOnChain(o.id)}>Cancel with wallet</Button>}
          </span>
        ) : mine ? <span className="text-[11px] text-[var(--text-dim)]" data-testid="rest-final">{o.final === "chain" ? "final, on the chain" : o.final === "servers" ? "final" : ""}</span> : null}
      </td>
    </tr>
  );
};

export const OpenOrdersPanel: FC<{ rest: RestingView; asset: string; connected: boolean }> = ({ rest, asset, connected }) => {
  const [said, setSaid] = useState<Said | null>(null);
  const wrap = (p: Promise<Said>) => void p.then(setSaid);
  const hasStop = rest.orders.some((o) => o.kind === "stop" && (o.tone === "live" || o.tone === "busy"));
  if (!connected) return <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">Connect a wallet to see your stops and limit orders.</p>;
  return (
    <section data-testid="rest-panel" aria-label="Open orders" className="space-y-3 px-4 pb-4">
      {rest.away && <ServersAwayNote shown={rest.orders.length > 0} />}
      {rest.needsSign && (
        <div data-testid="rest-sign" className="flex flex-wrap items-center gap-3 text-[13px] text-[var(--text-secondary)]">
          <span>This browser has no key for this account.</span>
          <Button size="sm" variant="secondary" className={tap} disabled={rest.busy !== null} loading={rest.busy === "sign"} data-testid="rest-sign-button" onClick={() => wrap(rest.signToSee())}>Sign once with your wallet to see your orders on this device</Button>
        </div>
      )}
      {rest.orders.length === 0 ? (
        !rest.needsSign && <p data-testid="rest-empty" className="text-[13px] text-[var(--text-secondary)]">No stop losses, take profits or limit orders. Set a stop loss or take profit with TP/SL on your position, or a limit order in the order box.</p>
      ) : (
        <div className="overflow-x-auto max-sm:overflow-visible">
          <table role="table" className="w-full sm:min-w-[820px] max-sm:block">
            <thead className="max-sm:hidden"><tr><th className={thCls}>Order</th><th className={`${thCls} text-right`}>Size</th><th className={`${thCls} text-right`}>Trigger / limit</th><th className={`${thCls} text-right`}>Worst price</th><th className={thCls}>State</th><th className={`${thCls} text-right`}>Held by</th><th className={thCls}><span className="sr-only">Cancel</span></th></tr></thead>
            <tbody role="rowgroup" className="max-sm:block">{rest.orders.map((o) => <OrderRow key={o.id} o={o} rest={rest} asset={asset} mine />)}</tbody>
          </table>
        </div>
      )}
      {hasStop && <StopNote />}
      <div className="flex flex-wrap items-center gap-3">
        {rest.orders.some((o) => o.cancellable) && <Button size="sm" variant="secondary" className={tap} data-testid="rest-cancel-all" disabled={rest.busy !== null} loading={rest.busy === "wallet"} onClick={() => wrap(rest.cancelAllWallet())}>Cancel all with your wallet</Button>}
        {rest.needsSign === false && rest.orders.length > 0 && <span className="text-[11px] text-[var(--text-dim)]">Cancel all works also when the price servers are away.</span>}
      </div>
      {said && <Notice tone={said.tone === "bad" ? "error" : said.tone === "warn" ? "warn" : "info"} testid="rest-said">{said.text}</Notice>}
      <HowThisWorks />
    </section>
  );
};
