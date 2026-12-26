"use client";

/**
 * The shared parts of the Lean pages: one way to show a figure, a market, an amount with its colour, an address, a button that is working, and a word of help.
 * Presentation only: every number comes in ready from lib/engine. Colour carries meaning: green and red for gain and loss and for long and short, purple for what can be pressed,
 * white for the figures that matter, grey for labels. Unknown is a dash, never a zero.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import Link from "next/link";
import { Button, type ButtonProps } from "@/components/ui/Button";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { MarketImg, MarketName } from "./TokenImg";
import { cents, pnlTone } from "./PositionCells";
import { explorerAddr, mono, shortKey, usd } from "./ui";

export type Tone = "long" | "short" | "warn" | "dim" | null;
const TONE: Record<Exclude<Tone, null>, string> = { long: "var(--long)", short: "var(--short)", warn: "var(--warning)", dim: "var(--text-secondary)" };
export const toneColor = (t: Tone | undefined): string => (t ? TONE[t] : "var(--text)");
/** the ring of everything that can be reached with the keyboard */
export const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]";
/** a label over a figure or a column */
export const labelCls = "text-[11px] font-medium leading-4 text-[var(--text-secondary)]";

/** money with a sign and its colour. null = not known: a dash, and no colour. Less than a cent is zero and has no colour either */
export const Amount: FC<{ v: bigint | null | undefined; /** no colour and no plus: a sum that is held, not won */ plain?: boolean; testid?: string; className?: string }> = ({ v, plain, testid, className = "" }) => {
  const c = v == null ? null : plain ? v : cents(v);
  return <span data-testid={testid} className={`tabular-nums ${className}`} style={{ ...mono, color: plain || c === null ? undefined : pnlTone(c) }}>{c === null ? "–" : `${!plain && c > 0n ? "+" : ""}${usd(c)}`}</span>;
};

/** long and short as a small label with its colour, and the leverage beside it */
export const Side: FC<{ side: "long" | "short"; lever?: string | null; testid?: string }> = ({ side, lever, testid }) => (
  <span data-testid={testid} data-side={side} className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] font-semibold capitalize leading-4 tabular-nums"
    style={{ color: side === "long" ? "var(--long)" : "var(--short)", background: `color-mix(in srgb, ${side === "long" ? "var(--long)" : "var(--short)"} 12%, transparent)` }}>{side}{lever ? <span style={mono}>{lever}</span> : null}</span>
);

/**
 * One figure with its label: `size` lg for the one that matters most on a page. `value` undefined = still loading (a grey bar of the same height, so nothing jumps); null = not known.
 * `sub` is one short line under it.
 */
export const StatTile: FC<{ label: ReactNode; value: ReactNode | null | undefined; sub?: ReactNode; tone?: Tone; size?: "lg" | "md" | "sm"; help?: ReactNode; testid?: string; className?: string }> = ({ label, value, sub, tone, size = "md", help, testid, className = "" }) => {
  const s = size === "lg" ? "text-[32px] leading-10 sm:text-[40px] sm:leading-[48px]" : size === "md" ? "text-[20px] leading-7" : "text-[15px] leading-6";
  return (
    <div className={`min-w-0 ${className}`}>
      <div className={`flex items-center gap-1 ${labelCls}`}>{label}{help ? <Help label={typeof label === "string" ? label : "this figure"}>{help}</Help> : null}</div>
      <div className={`mt-0.5 font-medium tabular-nums ${s}`} style={{ ...mono, color: toneColor(tone) }}>
        {value === undefined ? <span data-testid={testid} aria-label="Loading" className="inline-block h-[0.8em] w-[5ch] max-w-full animate-pulse rounded-sm bg-[var(--border)] align-middle motion-reduce:animate-none" /> : <span data-testid={testid}>{value ?? "–"}</span>}
      </div>
      {sub ? <div className="mt-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">{sub}</div> : null}
    </div>
  );
};

/** a market as people know it: picture and name, and what is said beside it. `href` makes the name the link to its page */
export const MarketLabel: FC<{ it: Partial<Pick<MarketItem, "mint" | "official" | "asset" | "label">> | null | undefined; name: string; href?: string; size?: number; /** beside the name */ side?: ReactNode; /** under it */ sub?: ReactNode; testid?: string }> = ({ it, name, href, size = 32, side, sub, testid }) => (
  <div className="flex min-w-0 items-center gap-3">
    <MarketImg it={it ?? { label: name }} size={size} />
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        {href ? <Link href={href} data-testid={testid} title={name} className={`-my-2.5 truncate rounded-sm py-2.5 text-[15px] font-semibold text-[var(--text)] transition-colors hover:text-[var(--accent-text)] ${ring}`}><MarketName name={name} /></Link>
          : <span data-testid={testid} title={name} className="truncate text-[15px] font-semibold text-[var(--text)]"><MarketName name={name} /></span>}
        {side}
      </div>
      {sub ? <div className="text-[12px] leading-4 text-[var(--text-secondary)]">{sub}</div> : null}
    </div>
  </div>
);

/**
 * A word of help behind a "?": closed until it is asked for, open until Escape or a press outside. For what explains; a warning that stands between a person and a loss stays on the page.
 * The words are in the page also while shut.
 */
export const Help: FC<{ /** what it explains, for a screen reader */ label: string; children: ReactNode; testid?: string; /** the side of the mark the box hangs from */ align?: "left" | "right" }> = ({ label, children, testid, align = "left" }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLSpanElement>(null), note = useRef<HTMLSpanElement>(null), [shift, setShift] = useState(0), [fit, setFit] = useState<{ up: boolean; max: number } | null>(null), id = useId();
  // it stays on the screen wherever the mark stands: moved sideways, and where it would run under the bottom bar of a phone, hung on the side of the mark with more room and scrolled inside
  useLayoutEffect(() => {
    if (!open || !note.current || !box.current) { setShift(0); setFit(null); return; }
    const r = note.current.getBoundingClientRect(), w = document.documentElement.clientWidth;
    setShift(r.right > w - 8 ? w - 8 - r.right : r.left < 8 ? 8 - r.left : 0);
    const floor = window.innerHeight - (document.querySelector<HTMLElement>('[aria-label="Bottom tab bar"]')?.offsetHeight ?? 0) - 8;
    if (r.bottom <= floor) return;
    const below = floor - r.top, above = box.current.getBoundingClientRect().top - 72; // 72: the header and a gap
    setFit({ up: above > below, max: Math.max(120, above, below) });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <span ref={box} className="relative inline-flex">
      {/* the mark is small, the place to press it is 40 px */}
      <button type="button" data-testid={testid} aria-label={`About ${label}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        className={`relative inline-flex h-4 !min-h-0 w-4 items-center justify-center rounded-full border border-[var(--border-hover)] text-[10px] font-semibold leading-none text-[var(--text-secondary)] transition-colors before:absolute before:-inset-3 before:content-[''] hover:border-[var(--accent-text)] hover:text-[var(--accent-text)] ${ring}`}>?</button>
      <span ref={note} id={id} role="note" hidden={!open} style={{ ...(shift ? { translate: `${shift}px 0` } : {}), ...(fit ? { maxHeight: `${fit.max}px`, overflowY: "auto" } : {}) }} className={`absolute ${fit?.up ? "bottom-6" : "top-6"} z-30 w-64 max-w-[calc(100vw-3rem)] whitespace-normal rounded-sm border border-[var(--border-hover)] bg-[var(--bg-surface)] p-3 text-left text-[12px] font-normal normal-case leading-[18px] tracking-normal text-[var(--text)] shadow-lg ${align === "right" ? "right-0" : "left-0"}`}>{children}</span>
    </span>
  );
};

/** an address for the few who need it: one press copies it, the arrow opens the explorer. Never in place of a name */
export const AddressLine: FC<{ address: string; label?: string; /** without its letters: under a name, where the word is enough */ bare?: boolean; testid?: string }> = ({ address, label = "Market address", bare, testid }) => {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1_500); return () => clearTimeout(t); }, [done]);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] text-[var(--text-secondary)]">
      <button type="button" data-testid={testid} title={address} aria-label={`Copy ${label.toLowerCase()} ${address}`} onClick={() => { void navigator.clipboard?.writeText(address).then(() => setDone(true), () => {}); }}
        className={`relative !min-h-0 rounded-sm transition-colors before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:text-[var(--text)] ${ring}`}>{label}{bare ? (done ? " copied" : " ⧉") : <> <span style={mono}>{done ? "copied" : shortKey(address)}</span></>}</button>
      <a href={explorerAddr(address)} target="_blank" rel="noreferrer" aria-label={`Open ${label.toLowerCase()} in the explorer`} className={`relative !min-h-0 rounded-sm px-1 before:absolute before:-inset-y-3 before:-left-1 before:-right-3 before:content-[''] hover:text-[var(--accent-text)] ${ring}`}>↗</a>
    </span>
  );
};

/**
 * A button that shows it is working without moving: the label keeps its place (and the button its width) while a spinner, with `busyText` when it is given, stands in the same place.
 * Use it wherever a press waits for the wallet or the chain.
 */
export const BusyButton: FC<Omit<ButtonProps, "loading" | "iconLeft" | "iconRight"> & { busy?: boolean; /** what it is doing, short: "Approve in wallet" */ busyText?: string; /** the same for a screen reader only, where the button is too narrow for it */ busyLabel?: string; /** only for a button as wide as its place whose words can be any length (a token's name): they are cut. Any other button never gets narrower than its words */ clip?: boolean }> = ({ busy = false, busyText, busyLabel = "Working", clip = false, disabled, children, className = "", ...rest }) => (
  <Button {...rest} disabled={disabled || busy} aria-busy={busy || undefined} className={`pointer-coarse:min-h-10 aria-busy:*:text-[var(--text)] ${className}`}>
    <span className="grid min-w-0 place-items-center [&>*]:col-start-1 [&>*]:row-start-1">
      <span className={`${clip ? "min-w-0 max-w-full truncate" : ""} ${busy ? "invisible" : ""}`.trim() || undefined}>{children}</span>
      {busy ? (
        <span className="flex min-w-0 max-w-full items-center justify-center gap-2">
          <svg aria-hidden="true" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" className="shrink-0 animate-spin motion-reduce:animate-none"><path d="M12 2a10 10 0 0 1 10 10" /></svg>
          {busyText ? <span className="truncate">{busyText}</span> : <span className="sr-only">{busyLabel}</span>}
        </span>
      ) : null}
    </span>
  </Button>
);

/** a block of a page: a title that can be read, a count beside it, and what can be done with all of it on the right */
export const Card: FC<{ title?: ReactNode; count?: number; right?: ReactNode; children: ReactNode; testid?: string; id?: string; className?: string; /** without its frame, for a block that has nothing to show now */ bare?: boolean }> = ({ title, count, right, children, testid, id, className = "", bare }) => (
  <section id={id} data-testid={testid} className={`scroll-mt-24 ${bare ? "" : "rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]"} ${className}`}>
    {title || right ? (
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">{title}{count ? <span className="rounded-full bg-[var(--bg-surface)] px-2 text-[12px] font-medium leading-5 text-[var(--text-secondary)]" style={mono}>{count}</span> : null}</h2>
        {right}
      </div>
    ) : null}
    {children}
  </section>
);

/** nothing here yet: one line and the next step */
export const NextStep: FC<{ children: ReactNode; action?: ReactNode; testid?: string }> = ({ children, action, testid }) => (
  <div data-testid={testid} className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-dashed border-[var(--border-hover)] px-4 py-3 text-[13px] text-[var(--text)] sm:px-5">{children}{action}</div>
);

/** rows on their way: the same height as what comes */
export const Rows: FC<{ n?: number; testid?: string }> = ({ n = 2, testid }) => (
  <div data-testid={testid} aria-busy="true" aria-label="Loading" role="status">{Array.from({ length: n }, (_, i) => <div key={i} className="flex h-16 items-center gap-3 border-t border-[var(--border)] px-4 sm:px-5"><span className="h-8 w-8 animate-pulse rounded-full bg-[var(--border)] motion-reduce:animate-none" /><span className="h-3 w-32 animate-pulse rounded-sm bg-[var(--border)] motion-reduce:animate-none" /></div>)}</div>
);
