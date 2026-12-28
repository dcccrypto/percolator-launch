"use client";

/**
 * Only the rows near the screen are drawn: thousands of rows of one height, inside whatever scrolls the page. The box around them keeps the height of all of them with its padding,
 * so the scroll bar is true. A few rows beyond the screen are drawn too, the head of the table with them: it is then above what is seen, as it would be in a whole table.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type RefObject, type UIEvent } from "react";

/** the window moves in steps: a scroll of a row or two draws nothing, the rows kept beyond the screen cover it */
const OVER = 12, STEP = 6, FROM = 80;
export interface Window { box: RefObject<HTMLDivElement | null>; start: number; end: number; above: number; below: number; onFocus: (e: FocusEvent) => void }
export function useWindowed(count: number): Window {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState({ first: 0, seen: 30, row: 41 });
  const on = count > FROM;
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const el = box.current; if (!el) return;
      const rows = el.querySelectorAll<HTMLElement>("tbody > tr[data-testid]"), a = rows[0], b = rows[1];
      // two rows that follow each other say how high one is, its line included
      const row = a && b && b.offsetTop > a.offsetTop ? b.offsetTop - a.offsetTop : 0;
      const top = el.getBoundingClientRect().top;
      setAt((was) => { const h = row || was.row, first = Math.max(0, Math.floor(-top / h / STEP) * STEP), seen = Math.ceil(window.innerHeight / h); return first === was.first && seen === was.seen && h === was.row ? was : { first, seen, row: h }; });
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(read); };
    read();
    // scroll does not bubble: caught on its way down, whichever element is the one that scrolls
    document.addEventListener("scroll", soon, { capture: true, passive: true }); window.addEventListener("resize", soon);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("scroll", soon, { capture: true }); window.removeEventListener("resize", soon); };
  }, [on, count]);
  // where the keyboard goes the window goes, also before the page has scrolled there: the next rows are then drawn, and Tab goes on to the next market, never out of the list
  const onFocus = (e: FocusEvent) => {
    const n = Number((e.target as Element).closest("tr[aria-rowindex]")?.getAttribute("aria-rowindex")) - 2;
    if (n >= 0) setAt((was) => (n < was.first ? { ...was, first: n } : n >= was.first + was.seen ? { ...was, first: n - was.seen + 1 } : was));
  };
  if (!on) return { box, start: 0, end: count, above: 0, below: 0, onFocus };
  const start = Math.max(0, Math.min(at.first, Math.max(0, count - at.seen)) - OVER), end = Math.min(count, start + at.seen + 2 * OVER);
  return { box, start, end, above: start * at.row, below: (count - end) * at.row, onFocus };
}

/** the same for a list that scrolls in its own box, with rows of a few known heights */
export function useWindowedList(box: RefObject<HTMLElement | null>, count: number, heightOf: (i: number, phone: boolean) => number): { start: number; end: number; above: number; below: number; onScroll: (e: UIEvent<HTMLElement>) => void } {
  const [at, setAt] = useState({ top: 0, high: 900, phone: false }), on = count > FROM;
  const read = (el: HTMLElement) => setAt((was) => { const next = { top: el.scrollTop, high: el.clientHeight || was.high, phone: !!window.matchMedia?.("(max-width: 767px)").matches }; return Math.abs(next.top - was.top) < 96 && next.high === was.high && next.phone === was.phone ? was : next; });
  useLayoutEffect(() => { if (on && box.current) read(box.current); }, [on, count]); // eslint-disable-line react-hooks/exhaustive-deps
  // where each row begins
  const tops = useMemo(() => { if (!on) return null; const t = new Float64Array(count + 1); for (let i = 0; i < count; i++) t[i + 1] = t[i]! + heightOf(i, at.phone); return t; }, [on, count, at.phone, heightOf]);
  const onScroll = (e: UIEvent<HTMLElement>) => { if (on) read(e.currentTarget); };
  if (!tops) return { start: 0, end: count, above: 0, below: 0, onScroll };
  const find = (y: number) => { let lo = 0, hi = count; while (lo < hi) { const mid = (lo + hi) >> 1; if (tops[mid + 1]! <= y) lo = mid + 1; else hi = mid; } return lo; };
  const start = Math.max(0, find(at.top) - OVER), end = Math.min(count, find(at.top + at.high) + OVER + 1);
  return { start, end, above: tops[start]!, below: tops[count]! - tops[end]!, onScroll };
}
