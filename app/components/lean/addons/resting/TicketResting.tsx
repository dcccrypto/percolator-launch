"use client";

/** The parts of the order box that are for resting orders: the Market / Limit switch, the Limit form, and the "Take profit / Stop loss" fold of a market order. */
import { useEffect, useState, type FC, type ReactNode } from "react";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { Button } from "@/components/ui/Button";
import { inputCls, mono, price, qty, usd } from "@/components/lean/app/ui";
import type { RestingView, Said } from "@/hooks/lean/addons/useResting";
import { parseUnits } from "@/lib/engine/units";
import { SLIPPAGE_BPS, type Holding } from "@/lib/engine/addons/seat/resting";
import { HowThisWorks, ServersAwayNote, StopNote } from "./notes";
import { away } from "./TpSlDialog";

const label = "text-[10px] uppercase tracking-[0.15em] text-[var(--text)]";
const tone = (x: Said) => (x.tone === "bad" ? "var(--short)" : x.tone === "warn" ? "var(--warning)" : "var(--long)");

export const ModeSwitch: FC<{ mode: "market" | "limit"; setMode: (m: "market" | "limit") => void }> = ({ mode, setMode }) => (
  <div role="group" aria-label="Order type" className="mb-3 flex gap-1" data-testid="seat-mode">
    {(["market", "limit"] as const).map((m) => (
      <button key={m} type="button" data-testid={`seat-mode-${m}`} aria-pressed={mode === m} onClick={() => setMode(m)}
        className={`flex-1 border-b-2 py-1.5 text-[11px] font-medium uppercase tracking-[0.1em] pointer-coarse:min-h-11 ${mode === m ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-secondary)]"}`}>{m === "market" ? "Market" : "Limit"}</button>
    ))}
  </div>
);

/** A limit order: the price, the size, buy or sell (the side buttons of the box). It is held by the price servers and fires when the price is at or better than yours. */
export const LimitSection: FC<{ rest: RestingView; buys: boolean; asset: string }> = ({ rest, buys, asset }) => {
  const pBox = useTypedAmount("limit-price", rest.of), sBox = useTypedAmount("limit-size", rest.of), p = pBox.text ?? "", size = sBox.text ?? "", [inUsd, setInUsd] = useState(true), [busy, setBusy] = useState(false), [said, setSaid] = useState<Said | null>(null);
  useEffect(() => { if (pBox.text || sBox.text) setSaid(null); }, [pBox.text, sBox.text]);
  const limit = parseUnits(p, 6), entered = parseUnits(size, 6);
  const q = entered === null || !limit ? null : inUsd ? (entered * 1_000_000n) / limit : entered;
  const wish = limit && q ? ({ kind: "limit", buys, qty: q, limit } as const) : null, pv = wish ? rest.preview(wish) : null;
  const reached = !!limit && rest.mark > 0n && (buys ? limit >= rest.mark : limit <= rest.mark);
  const error = p.trim() && !limit ? "Type a price like 28.50." : pv?.error ?? null, verb = buys ? "buy" : "sell";
  const ok = !!wish && !error && !rest.cannotSet && !busy;
  const go = async () => { if (!wish) return; setBusy(true); const doneP = pBox.sending(), doneS = sBox.sending(); let out: "landed" | "failed" = "failed"; try { const r = await rest.place(wish); setSaid(r); out = r.tone !== "bad" ? "landed" : "failed"; } finally { doneP(out); doneS(out); setBusy(false); } };
  return (
    <div data-testid="limit-section" className="space-y-2">
      {rest.away && <ServersAwayNote shown={false} />}
      <div className="flex items-center justify-between"><label htmlFor="limit-price" className={label}>Limit price</label><span className="text-[11px] tabular-nums text-[var(--text-secondary)]">price now {price(rest.mark)}</span></div>
      <input id="limit-price" data-testid="limit-price" className={`${inputCls} text-right text-[14px] pointer-coarse:min-h-11`} style={mono} inputMode="decimal" autoComplete="off" value={p} readOnly={pBox.locked} onChange={(e) => pBox.type(e.target.value)} />
      {limit ? <p className="text-right text-[11px] tabular-nums text-[var(--text-secondary)]" data-testid="limit-away">{away(limit, rest.mark, "the price now")}</p> : null}
      <label htmlFor="limit-size" className={label}>Size</label>
      <div className="flex gap-1.5">
        <input id="limit-size" data-testid="limit-size" className={`${inputCls} flex-1 text-right text-[14px] pointer-coarse:min-h-11`} style={mono} inputMode="decimal" autoComplete="off" value={size} readOnly={sBox.locked} onChange={(e) => sBox.type(e.target.value)} />
        <button type="button" data-testid="limit-unit" aria-label={`Size in ${inUsd ? "USD" : asset}. Switch to ${inUsd ? asset : "USD"}`} onClick={() => { setInUsd(!inUsd); sBox.type(""); }} className="w-20 shrink-0 truncate border border-[var(--border)] bg-[var(--bg-elevated)] px-1 text-[10px] font-medium uppercase tracking-[0.1em] text-[var(--text-secondary)] pointer-coarse:min-h-11">{inUsd ? "USD" : asset} ⇄</button>
      </div>
      {q ? <p className="text-right text-[11px] tabular-nums text-[var(--text-secondary)]" data-testid="limit-other">{inUsd ? `≈ ${qty(q, 4)} ${asset}` : `≈ ${usd((q * (limit ?? 0n)) / 1_000_000n)}`}</p> : null}
      <p className="text-[11px] text-[var(--text-secondary)]" data-testid="limit-worst">{buys ? "You pay at most" : "You get at least"} <span style={mono} className="text-[var(--text)]">{limit ? price(limit) : "–"}</span>. It fires when two servers see the market at your price or better.</p>
      {reached && !error && <p data-testid="limit-reached" className="text-[12px] text-[var(--warning)]">This price is reached already, so the order fires right away, at the market price or better.</p>}
      {error && <p data-testid="limit-error" role="alert" className="text-[12px] text-[var(--short)]">{error}</p>}
      {rest.cannotSet && <p data-testid="limit-cannot" className="text-[12px] text-[var(--warning)]">{rest.cannotSet}</p>}
      <Button fullWidth size="lg" variant={buys ? "primary" : "destructive"} data-testid="limit-submit" disabled={!ok} loading={busy} onClick={() => void go()}
        style={ok ? { background: buys ? "var(--long)" : "var(--short)", borderColor: "transparent", color: buys ? "#04130d" : "#fff" } : undefined}>
        {`Set limit ${verb}${q && limit ? ` ${qty(q, 4)} ${asset} at ${price(limit)}` : ""}`}
      </Button>
      {said && <p data-testid="limit-said" role="status" className="text-[12px]" style={{ color: tone(said) }}>{said.text}</p>}
      <HowThisWorks stop={false} />
    </div>
  );
};

/** "Take profit / Stop loss" under a market order: set as soon as the fill is confirmed. A stop only ever closes. */
export interface Attach { holding: Holding; stop?: bigint; take?: bigint }
export function useAttach(rest: RestingView | undefined, buys: boolean): { fold: ReactNode; wanted: () => Attach | null; after: (a: Attach) => void; said: ReactNode } {
  const stopBox = useTypedAmount("attach-stop", rest?.of ?? ""), takeBox = useTypedAmount("attach-take", rest?.of ?? ""), stop = stopBox.text ?? "", take = takeBox.text ?? "", [out, setOut] = useState<Said[] | null>(null);
  useEffect(() => { if (stopBox.text || takeBox.text) setOut(null); }, [stopBox.text, takeBox.text]);
  const holding: Holding = buys ? "long" : "short", st = parseUnits(stop, 6), tk = parseUnits(take, 6);
  const err = (kind: "stop" | "take", t: bigint | null, text: string): string | null => { if (!text.trim() || !rest) return null; if (!t) return "Type a price like 27.50."; return rest.preview({ kind, holding, qty: "all", trigger: t, slippageBps: SLIPPAGE_BPS[kind] }).error ?? null; };
  const eS = err("stop", st, stop), eT = err("take", tk, take);
  const wanted = () => (!rest || (!stop.trim() && !take.trim()) || eS || eT ? null : { holding, ...(st && stop.trim() ? { stop: st } : {}), ...(tk && take.trim() ? { take: tk } : {}) });
  const after = (a: Attach) => { if (!rest) return; const doneS = stopBox.sending(), doneT = takeBox.sending(); void rest.placeAttached(a).then((o) => { setOut(o); const good = o.length > 0 && o.every((x) => x.tone !== "bad"); doneS(good ? "landed" : "failed"); doneT(good ? "landed" : "failed"); }, () => { doneS("failed"); doneT("failed"); }); };
  const inp = (kind: "stop" | "take", box: typeof stopBox, msg: string | null) => (
    <div className="space-y-1"><label htmlFor={`attach-${kind}`} className={label}>{kind === "stop" ? "Stop loss price" : "Take profit price"}</label>
      <input id={`attach-${kind}`} data-testid={`attach-${kind}`} className={`${inputCls} text-right text-[14px] pointer-coarse:min-h-11`} style={mono} inputMode="decimal" autoComplete="off" value={box.text ?? ""} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
      {msg && <p data-testid={`attach-${kind}-error`} role="alert" className="text-[12px] text-[var(--short)]">{msg}</p>}</div>
  );
  const fold = !rest ? null : (
    <details data-testid="attach-fold" className="mt-3 border border-[var(--border)]/60 px-3 py-1 text-[12px] text-[var(--text-secondary)]">
      <summary className="cursor-pointer select-none py-1 pointer-coarse:min-h-11 pointer-coarse:py-3">Take profit / Stop loss</summary>
      <div className="space-y-2 pb-2">
        <p>Set as soon as your order is filled. Each closes the whole position and never opens a new one.</p>
        {inp("stop", stopBox, eS)}<StopNote testid="attach-stop-note" />{inp("take", takeBox, eT)}
        {rest.cannotSet && (stop.trim() || take.trim()) ? <p className="text-[var(--warning)]">{rest.cannotSet}</p> : null}
      </div>
    </details>
  );
  const said = out ? <ul data-testid="attach-said" role="status" className="mt-2 space-y-1 text-[12px]">{out.map((x, i) => <li key={i} style={{ color: tone(x) }}>{x.text}</li>)}</ul> : null;
  return { fold, wanted, after, said };
}
