"use client";
/** What every part of the kit stands on: tones, the keyboard ring, small pictures. */
import type { FC } from "react";

export type Tone = "long" | "short" | "warn" | "act" | "dim" | null;
const TONE: Record<Exclude<Tone, null>, string> = { long: "var(--long)", short: "var(--short)", warn: "var(--warning)", act: "var(--act)", dim: "var(--text-secondary)" };
export const toneColor = (t: Tone | undefined): string => (t ? TONE[t] : "var(--text)");
export const toneCls = (t: Tone | undefined): string => (t === "long" ? "text-long" : t === "short" ? "text-short" : t === "warn" ? "text-warn" : t === "act" ? "text-act" : t === "dim" ? "text-soft" : "text-ink");
/** the ring of everything that can be reached with the keyboard */
export const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-act";
/** the same inside something that cuts what stands over its edge */
export const ringIn = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-act";
/** a label over a figure or a column */
export const labelCls = "text-label text-soft";
/** a small mark whose place to press is 40 px */
export const reach = "relative before:absolute before:left-1/2 before:top-1/2 before:size-10 before:-translate-x-1/2 before:-translate-y-1/2 before:content-['']";

const PATHS = {
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4", down: "m6 9 6 6 6-6", right: "m9 6 6 6-6 6", left: "m15 6-6 6 6 6", close: "M6 6l12 12M18 6 6 18", check: "m5 12.5 4.5 4.5L19 7.5",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5", out: "M8 16 17 7M9 7h8v8", menu: "M4 7h16M4 12h16M4 17h16", more: "M5 12h.01M12 12h.01M19 12h.01", plus: "M12 5v14M5 12h14", swap: "M7 4 3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4", moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z",
  wallet: "M4 7h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h12M16 13h.01", star: "m12 4 2.5 5.1 5.5.8-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.8Z", warn: "M12 4 2.5 20h19L12 4ZM12 10v5M12 17.5h.01",
  safe: "M4 5h16v13H4zM7 18v2M17 18v2M12 8.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 11.5h.01",
  list: "M4 6h16M4 12h16M4 18h10", chart: "M7 4v16M17 4v16M5 8h4v7H5zM15 6h4v8h-4z", rocket: "M12 3c4 2.5 5 7 4 12H8c-1-5 0-9.500 4-12ZM8 12l-3 4v3l3-2M16 12l3 4v3l-3-2M12 8.500h.01", person: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM5 20c.7-3.600 3.500-5 7-5s6.300 1.400 7 5",
} as const;
export type IconName = keyof typeof PATHS;
/** a picture of one line, in the colour of the text beside it. It says nothing alone: the button around it has the words */
export const Icon: FC<{ name: IconName; size?: number; filled?: boolean; className?: string }> = ({ name, size = 16, filled, className = "" }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={name === "more" ? 3 : 1.75} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}><path d={PATHS[name]} /></svg>
);
export const Spinner: FC<{ size?: number }> = ({ size = 14 }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" className="shrink-0 animate-spin motion-reduce:animate-none"><path d="M12 2a10 10 0 0 1 10 10" /></svg>
);
