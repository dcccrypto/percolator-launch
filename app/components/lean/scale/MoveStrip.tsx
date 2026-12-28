"use client";
/** Every market by its move today, on one ruler: 0 in the middle. Pull over a part of it and the list shows only that part; a press without pulling shows all again. */
import { useEffect, useMemo, useRef, useState, type FC, type KeyboardEvent } from "react";
import { ringIn } from "../kit/base";
import { Button } from "../kit/button";
import { percentText } from "../kit/figures";
import { moveAt, moveBins, moveOf, type MoveRange } from "./strip-math";

const WIDE = [-75, -50, -25, -10, -2, 0, 2, 10, 25, 50, 75], SMALL = [-50, -10, 0, 10, 50], pc = (v: number) => (moveAt(v) <= 0 ? "-100%" : moveAt(v) >= 1 ? "over +100%" : percentText(v, { signed: v !== 0, dp: Math.abs(v) < 10 ? 1 : 0 }));
/** whole per cents, below 10 half ones: what a finger can hit */
const neat = (v: number) => { const s = Math.abs(v) < 10 ? 0.5 : 1; return Math.round(v / s) * s; };
export const MoveStrip: FC<{ moves: readonly (number | null | undefined)[]; range: MoveRange | null; onRange: (r: MoveRange | null) => void; testid?: string }> = ({ moves, range, onRange, testid }) => {
  const box = useRef<HTMLDivElement>(null), from = useRef<{ id: number; at: number } | null>(null), [w, setW] = useState(1200);
  const count = moves.length, cols = Math.max(20, Math.floor(w / 3)), bins = useMemo(() => moveBins(moves, cols), [moves, cols]), high = w < 640 ? 34 : 48, narrow = w < 640, /* a handful is seen better in the list itself. It stands while figures are on their way, so nothing moves when they come */ enough = count >= 8, /* few: each market is a mark of its own */ single = count - bins.none < 30;
  useEffect(() => {
    const el = box.current; if (!enough || !el || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(([e]) => { if (e && e.contentRect.width > 0) setW(Math.round(e.contentRect.width)); }); o.observe(el); return () => o.disconnect();
  }, [enough]);
  const { down, up } = useMemo(() => {
    // the root of the count, so that one market alone is still seen beside three hundred
    const d: string[] = [], u: string[] = []; bins.n.forEach((n, i) => {
      if (!n) return;
      const into = i < cols / 2 ? d : u, h = Math.max(4, Math.sqrt(n / bins.most) * high);
      if (single && n * 9 <= high) for (let k = 0; k < n; k++) into.push(`M${i * 3} ${high - k * 9}v-7h2v7z`);
      else into.push(`M${i * 3} ${high}v${-h.toFixed(1)}h2v${h.toFixed(1)}z`);
    }); return { down: d.join(""), up: u.join("") };
  }, [bins, cols, high, single]);
  if (!enough) return null;
  const at = (x: number) => { const b = box.current!.getBoundingClientRect(); return Math.min(1, Math.max(0, (x - b.left) / b.width)); };
  const pull = (a: number, b: number) => onRange([neat(moveOf(Math.min(a, b))), neat(moveOf(Math.max(a, b)))]);
  const a = range ? moveAt(range[0]) : 0, b = range ? moveAt(range[1]) : 1;
  const key = (end: 0 | 1) => (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 0.02 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -0.02 : 0;
    if (e.key === "Escape" && range) { e.stopPropagation(); onRange(null); return; }
    if (!by) return; e.preventDefault();
    const next = Math.min(1, Math.max(0, (end ? b : a) + by)); if (end ? next > a + 0.01 : next < b - 0.01) { const r = end ? ([a, next] as const) : ([next, b] as const); if (r[0] <= 0 && r[1] >= 1) onRange(null); else onRange([moveOf(r[0]), moveOf(r[1])]); }
  };
  const handle = (end: 0 | 1) => <span role="slider" tabIndex={0} aria-label={end ? "Moves up to" : "Moves from"} aria-valuemin={-100} aria-valuemax={100} aria-valuenow={Math.round(Math.max(-100, Math.min(100, moveOf(end ? b : a))))} aria-valuetext={pc(moveOf(end ? b : a))} onKeyDown={key(end)} className={`absolute inset-y-0 w-[3px] ${end ? "right-0" : "left-0"} ${range ? "bg-rule-you" : "bg-transparent"} ${ringIn}`} />;
  return (
    <div data-testid={testid} className="select-none bg-rule text-rule-ink">
      <div className="flex items-baseline justify-between gap-3 px-4 pt-2 text-label"><span>{range ? <>Moved between {pc(range[0])} and {pc(range[1])} today</> : narrow ? "All markets by today's move" : "Every market by its move today. Pull over a part of it to see only that."}</span>
        {range ? <Button kind="quiet" size="s" data-testid={testid ? `${testid}-all` : undefined} onClick={() => onRange(null)} className="-my-1.5 h-auto! px-0! text-rule-you! hover:bg-transparent!">Show all</Button> : bins.none ? <span className="text-rule-soft">{bins.none.toLocaleString("en-US")} without a figure today</span> : null}</div>
      <div ref={box} data-testid={testid ? `${testid}-area` : undefined} className="relative cursor-crosshair touch-pan-y" style={{ height: high + 26 }}
        onPointerDown={(e) => { if (e.button > 0 || (e.target as HTMLElement).closest("button")) return; from.current = { id: e.pointerId, at: at(e.clientX) }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ } }}
        onPointerMove={(e) => { const f = from.current; if (f && f.id === e.pointerId) { const x = at(e.clientX); if (Math.abs(x - f.at) > 0.012) pull(f.at, x); } }}
        onPointerUp={(e) => { const f = from.current; from.current = null; if (f && Math.abs(at(e.clientX) - f.at) <= 0.012) onRange(null); }} onPointerCancel={() => { from.current = null; }}>
        <svg aria-hidden="true" width={w} height={high} className="absolute left-0 top-1 block"><path d={down} className="fill-rule-short/70" /><path d={up} className="fill-rule-long/70" /><path d={`M${w / 2} 0v${high}`} className="stroke-rule-soft" strokeWidth={1} /></svg>
        <div aria-hidden="true">{(narrow ? SMALL : WIDE).map((v) => <span key={v} className="fig absolute bottom-0.5 -translate-x-1/2 text-label" style={{ left: `${moveAt(v) * 100}%` }}>{percentText(v, { signed: v !== 0, dp: 0 })}</span>)}</div>
        {/* what is not chosen steps back */}
        {range ? <><span aria-hidden="true" className="absolute inset-y-0 left-0 bg-rule/75" style={{ width: `${a * 100}%` }} /><span aria-hidden="true" className="absolute inset-y-0 right-0 bg-rule/75" style={{ width: `${(1 - b) * 100}%` }} /></> : null}
        <div className="pointer-events-none absolute inset-y-0" style={{ left: `${a * 100}%`, right: `${(1 - b) * 100}%` }}>{handle(0)}{handle(1)}</div>
      </div>
    </div>
  );
};
