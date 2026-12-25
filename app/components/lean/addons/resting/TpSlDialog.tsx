"use client";

/** Stop loss and take profit for an open position: two prices, how much to close, how much worse a price is accepted. Nothing is sent until "Set"; each field says at once why it would be refused. */
import { useEffect, useId, useState, type FC } from "react";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { inputCls, mono, price, qty } from "@/components/lean/app/ui";
import type { RestingView, Said } from "@/hooks/lean/addons/useResting";
import { SLIPPAGE_BPS, type Holding, type Wish } from "@/lib/engine/addons/seat/resting";
import { parseUnits } from "@/lib/engine/units";
import { HowThisWorks, StopNote } from "./notes";

export interface TpSlPosition { holding: Holding; size: bigint; entry: bigint | null }
const SHARES = [100, 75, 50, 25] as const;
/** how far a price is from another, in words: "10.0 % below the price now" */
export function away(p: bigint, ref: bigint | null, what: string): string | null {
  if (!ref || ref <= 0n) return null; const bps = ((p - ref) * 10_000n) / ref, a = bps < 0n ? -bps : bps;
  return `${(Number(a) / 100).toFixed(1)} % ${bps < 0n ? "below" : "above"} ${what}`;
}
const bpsOf = (t: string, fallback: bigint): bigint | null => { if (!t.trim()) return fallback; const n = Number(t.replace(",", ".")); return Number.isFinite(n) && n >= 0 && n <= 50 ? BigInt(Math.round(n * 100)) : null; };

export const TpSlDialog: FC<{ rest: RestingView; position: TpSlPosition; asset: string; onClose: () => void; /** prices typed in already (the preview page) */ initial?: { stop?: string; take?: string } }> = ({ rest, position, asset, onClose, initial }) => {
  const id = useId(), long = position.holding === "long", verb = long ? "Sell" : "Buy";
  const stopBox = useTypedAmount("tpsl-stop", rest.of), takeBox = useTypedAmount("tpsl-take", rest.of), stop = stopBox.text ?? "", take = takeBox.text ?? "", [share, setShare] = useState<(typeof SHARES)[number]>(100);
  const [stopRoom, setStopRoom] = useState("5"), [takeRoom, setTakeRoom] = useState("1"), [any, setAny] = useState(false);
  const [busy, setBusy] = useState(false), [said, setSaid] = useState<Said[] | null>(null);
  // prices typed in already (the preview page)
  useEffect(() => { if (initial?.stop) stopBox.type(initial.stop); if (initial?.take) takeBox.type(initial.take); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stopBox.text || takeBox.text) setSaid(null); }, [stopBox.text, takeBox.text]);
  const q: bigint | "all" = share === 100 ? "all" : (position.size * BigInt(share)) / 100n;

  type Field = { t: bigint | null; error?: string; w?: Wish; worst?: bigint };
  const field = (kind: "stop" | "take", text: string, room: string): Field | null => {
    if (!text.trim()) return null;
    const t = parseUnits(text, 6), slip = bpsOf(room, SLIPPAGE_BPS[kind]);
    if (t === null || t <= 0n) return { error: "Type a price like 27.50.", t: null };
    if (slip === null) return { error: "The room for a worse price is between 0 and 50 %.", t };
    const w: Wish = { kind, holding: position.holding, qty: q, trigger: t, slippageBps: slip, ...(kind === "stop" && any ? { any: true } : {}) }, p = rest.preview(w);
    return p.error !== undefined ? { error: p.error, t } : { w, worst: p.order.worst, t };
  };
  const s = field("stop", stop, stopRoom), k = field("take", take, takeRoom);
  const ready = [s, k].filter((x) => x && !x.error).length > 0 && ![s, k].some((x) => x?.error) && !rest.cannotSet;

  const set = async () => {
    setBusy(true); const out: Said[] = [], dS = stopBox.sending(), dT = takeBox.sending();
    try { for (const [name, f] of [["Stop loss", s], ["Take profit", k]] as const) if (f && f.w) { const r = await rest.place(f.w); out.push({ ...r, text: `${name}: ${r.text}` }); } }
    finally { setBusy(false); setSaid(out); const good = out.length > 0 && out.every((x) => x.tone !== "bad"); dS(good ? "landed" : "failed"); dT(good ? "landed" : "failed"); }
  };
  const row = (kind: "stop" | "take", box: typeof stopBox, f: ReturnType<typeof field>, room: string, setRoom: (v: string) => void) => (
    <div data-testid={`tpsl-${kind}`} className="space-y-1.5">
      <label htmlFor={`${id}-${kind}`} className="text-[10px] uppercase tracking-[0.15em] text-[var(--text)]">{kind === "stop" ? "Stop loss price" : "Take profit price"}</label>
      <input id={`${id}-${kind}`} data-testid={`tpsl-${kind}-input`} className={`${inputCls} text-right text-[14px] max-sm:min-h-11`} style={mono} inputMode="decimal" autoComplete="off" placeholder={kind === "stop" ? (long ? "below the price now" : "above the price now") : (long ? "above the price now" : "below the price now")} value={box.text ?? ""} readOnly={box.locked} onChange={(e) => box.type(e.target.value)} />
      {f && f.t && <p data-testid={`tpsl-${kind}-away`} className="text-[11px] tabular-nums text-[var(--text-secondary)]">{[away(f.t, position.entry, "your entry"), away(f.t, rest.mark, "the price now")].filter(Boolean).join(" · ")}</p>}
      {f?.error && <p data-testid={`tpsl-${kind}-error`} role="alert" className="text-[12px] text-[var(--short)]">{f.error}</p>}
      <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
        <label htmlFor={`${id}-${kind}-room`}>Room for a worse price</label>
        <input id={`${id}-${kind}-room`} data-testid={`tpsl-${kind}-room`} className="min-h-9 w-16 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 text-right text-[12px] tabular-nums text-[var(--text)] max-sm:min-h-11" inputMode="decimal" value={room} disabled={kind === "stop" && any} onChange={(e) => setRoom(e.target.value)} /> %
      </div>
      {f && !f.error && f.worst !== undefined && <p data-testid={`tpsl-${kind}-worst`} className="text-[11px] tabular-nums text-[var(--text-secondary)]">{verb === "Sell" ? "You get at least" : "You pay at most"} <span style={mono} className="text-[var(--text)]">{kind === "stop" && any ? "any price" : price(f.worst)}</span></p>}
    </div>
  );

  return (
    <Modal onClose={onClose} labelledBy={`${id}-title`} panelClassName="w-full max-w-md border border-[var(--border)] bg-[var(--bg)] p-4 shadow-2xl">
      <div data-testid="tpsl-dialog" className="space-y-4">
        <div>
          <h2 id={`${id}-title`} className="text-[15px] font-semibold text-[var(--text)]">Stop loss and take profit</h2>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">Your {position.holding} of {qty(position.size)} {asset}{position.entry ? `, entry ${price(position.entry)}` : ""}. Price now {price(rest.mark)}.</p>
        </div>
        {row("stop", stopBox, s, stopRoom, setStopRoom)}
        <label className="flex items-center gap-2 text-[12px] text-[var(--text)] max-sm:min-h-11"><input data-testid="tpsl-any" type="checkbox" checked={any} onChange={(e) => setAny(e.target.checked)} className="h-4 w-4" />{verb} at any price (the stop, not the take profit)</label>
        <StopNote />
        {row("take", takeBox, k, takeRoom, setTakeRoom)}
        <div role="group" aria-label="How much to close" className="flex gap-1" data-testid="tpsl-share">
          {SHARES.map((p) => <button key={p} type="button" data-testid={`tpsl-share-${p}`} aria-pressed={share === p} onClick={() => setShare(p)} className={`flex-1 border py-2 text-[12px] font-medium pointer-coarse:min-h-11 max-sm:min-h-11 ${share === p ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-secondary)]"}`}>{p === 100 ? "All" : `${p} %`}</button>)}
        </div>
        <p className="text-[11px] text-[var(--text-secondary)]">Closes {share === 100 ? "the whole position, whatever its size is by then" : `${share} % of it now`}. Only ever closes: it never opens a new position.</p>
        {rest.cannotSet && <p data-testid="tpsl-cannot" role="alert" className="text-[12px] text-[var(--warning)]">{rest.cannotSet}</p>}
        {said && <ul data-testid="tpsl-said" className="space-y-1 text-[12px]">{said.map((x, i) => <li key={i} style={{ color: x.tone === "bad" ? "var(--short)" : x.tone === "warn" ? "var(--warning)" : "var(--long)" }}>{x.text}</li>)}</ul>}
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1 max-sm:min-h-11" data-testid="tpsl-close" onClick={onClose}>{said ? "Done" : "Cancel"}</Button>
          <Button variant="primary" className="flex-1 max-sm:min-h-11" data-testid="tpsl-set" disabled={!ready || busy} loading={busy} onClick={() => void set()}>Set</Button>
        </div>
        <HowThisWorks />
      </div>
    </Modal>
  );
};

/** the button of the position row */
export const TpSlButton: FC<{ rest: RestingView; position: TpSlPosition; asset: string }> = ({ rest, position, asset }) => {
  const [open, setOpen] = useState(false);
  return <><Button size="sm" variant="secondary" className="max-sm:min-h-11 pointer-coarse:min-h-11" data-testid="tpsl-open" onClick={() => setOpen(true)}>TP/SL</Button>{open && <TpSlDialog rest={rest} position={position} asset={asset} onClose={() => setOpen(false)} />}</>;
};
