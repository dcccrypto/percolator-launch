"use client";

/** The order box of a market that trades from the wallet's one account (risk controller): one wallet prompt per order, with the quoted limit price. What it knows and does is core-order.ts: here it is only drawn. */
import type { FC } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { tokenLimitText, tokenPxText, tokenQtyText } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { closeNote, isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { Button, Fact, Facts, Field, Quick, Segmented, Slider, leverText } from "../../kit";
import { maxLevText } from "../shared";
import { ActionStatus, usd } from "../ui";
import { AfterOrderLines } from "./AfterOrderLines";
import { useCoreOrder, type Markets } from "./core-order";

const line = "text-[12px] leading-4 text-warn";
export const CoreTicket: FC<{ it: MarketItem; m: Markets; buys: boolean; setBuys: (v: boolean) => void }> = ({ it, m, buys, setBuys }) => {
  const { a, seatsOnly, box, inUsd, equity, max, noFree, size, per, q, connected, hasAccount, busy, blocked, gate, tooBig, notional, asset, feeBps, spreadBps, canSend, flip, setQty, lev, maxLev, setLev, send, held } = useCoreOrder({ it, m, buys });
  return (
    <section data-testid="lean-ticket" aria-label="Order" className="flex flex-col gap-2.5 bg-panel p-3 md:rounded-panel">
      <Segmented label="Side" value={buys ? "long" : "short"} onChange={(x) => setBuys(x === "long")} options={[{ id: "long", label: "Long", tone: "long", testid: "lean-side-long", hint: "Key L", disabled: box.locked }, { id: "short", label: "Short", tone: "short", testid: "lean-side-short", hint: "Key S", disabled: box.locked }]} />
      <div className="flex flex-col gap-1">
        <Field id="lean-size" label="Position size" testid="lean-size-input" placeholder="0" value={size} readOnly={box.locked} onChange={box.type} room
          note={max !== null && max > 0n ? <>up to {tokenQtyText(max, per)} {asset}</> : undefined} onMax={max !== null && max > 0n ? () => setQty(max) : undefined} maxTestid="lean-size-max"
          unit={inUsd ? "USD" : asset} unitTestid="lean-size-unit" unitLabel={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} onUnit={flip}
          errorTestid="lean-size-notional" hint={notional === null ? (size.includes(",") ? "Use a dot for decimals, like 1.5" : "Enter a size") : inUsd ? `≈ ${tokenQtyText(q, per, 6)} ${asset}` : `≈ ${usd(notional)}`} />
        <Quick label="A share of the largest order" disabled={!max || box.locked} items={[10n, 25n, 50n, 90n].map((p) => ({ label: `${p}%`, testid: `lean-size-pct-${p}`, say: `${p}% of the largest order`, onPick: () => { if (max) setQty((max * p) / 100n); } }))} />
      </div>
      <Slider id="lean-leverage" label="Leverage" testid="lean-leverage-slider" shownTestid="lean-leverage" title="Order value divided by the money it can use" min={0} max={maxLev || 1} value={Math.min(lev, maxLev || 1)} disabled={maxLev <= 0 || box.locked} text={leverText(lev)} onChange={setLev}
        shown={<>{equity > 0n ? (lev > 100 ? ">100×" : leverText(lev)) : "–"} <span className="text-soft">/ {maxLevText(it).replace("x", "×")}</span></>} />
      <Facts boxed>
        <Fact label="You get in at" testid={gate.quote ? "lean-quote" : undefined}>{gate.quote ? <>{tokenPxText(gate.quote.px, per)} <span className="text-soft">/ {tokenLimitText(gate.quote.limitPx, buys, per)}</span></> : "–"}</Fact>
        {feeBps !== undefined && spreadBps !== undefined && <Fact label="Fee / spread" testid="lean-cost-line">{(Number(feeBps) / 100).toFixed(2)}% / {(Number(spreadBps) / 100).toFixed(2)}%</Fact>}
        {!blocked && !isMarketStale(it) && <AfterOrderLines it={it} account={a.account} buys={buys} qty={q} px={gate.quote?.px} />}
      </Facts>
      {noFree ? <p data-testid="lean-ticket-no-free" className={line}>Your collateral is in use by other positions. Close one or deposit more.</p> : null}
      {!connected ? <div className="[&_button]:w-full"><ConnectButton /></div> : (
        <div>
          {!seatsOnly && a.account !== undefined && (!a.account || (a.account.equity <= 0n && a.account.positions.length === 0)) ? <p data-testid="lean-ticket-need-account" className="mb-1.5 text-soft">Deposit below to start trading.</p> : null}
          <Button kind={buys ? "long" : "short"} size="l" full data-testid="lean-open-submit" disabled={!canSend} busy={m.busy === "buy" || m.busy === "sell"} busyText="Sending" onClick={send}>
            {`${buys ? "Long" : "Short"} ${q && q > 0n ? tokenQtyText(q, per, 6) : ""} ${it.asset ?? ""}`}
          </Button>
        </div>
      )}
      {blocked ? <p data-testid="lean-ticket-blocked" className={line}>{blocked}</p> : gate.block ? <p data-testid="lean-ticket-block" className={line}>{gate.block}</p> : connected && hasAccount && tooBig ? <p data-testid="lean-ticket-too-big" className={line}>The most you can open now is about {tokenQtyText(max, per)} {asset}.</p> : null}
      {it.position && it.riskCfg && (
        <div className="flex gap-1 border-t border-line pt-2.5">
          {held !== 0n && [25n, 50n].map((p) => <Button key={String(p)} data-testid={`lean-close-${p}`} aria-label={`Close ${p}% of the position`} disabled={busy || m.partBusy(it.riskCfg!, held)} onClick={() => void m.closePart(it.riskCfg!, held, p)}>{`${p}%`}</Button>)}
          <Button full className="flex-1" data-testid="lean-close-position" disabled={busy} busy={m.busy === "close position"} busyText="Closing" onClick={() => void m.closePosition(it.riskCfg!)}>{`Close ${it.position.side} (${usd(it.position.notional)})`}</Button>
        </div>
      )}
      {it.position && it.riskCfg && closeNote(it) && <p data-testid="lean-close-old-price" className={line}>{closeNote(it)}</p>}
      {(m.status || m.actionError) && <ActionStatus status={m.status} tx={m.statusTx} error={m.actionError} testid="lean-trade-status" />}
    </section>
  );
};
