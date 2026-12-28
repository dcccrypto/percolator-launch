"use client";
/** A number on a page. `undefined` = on its way (a bar of its size, so nothing jumps), null = not known (a dash). Colour only where it says gain or loss, and there the sign stands with it. */
import { useEffect, useRef, type FC, type ReactNode } from "react";
import { directionOf, figureText, pricePlain, type FigureKind, type MoneyStyle } from "./figures";
import { labelCls, toneCls, type Tone } from "./base";
import { Skeleton } from "./state";
import { Help } from "./help";

const SIZE = { body: "text-cell", lead: "text-lead font-medium", amount: "text-price font-semibold tracking-[-0.015em]", price: "text-price font-semibold tracking-[-0.015em]", hero: "text-title font-medium tracking-[-0.02em] sm:text-amount" } as const;
/** "auto": green for more, red for less. null: the colour of the text around it */
export const Figure: FC<MoneyStyle & { kind: FigureKind; v: number | bigint | null | undefined; dp?: number; tone?: Tone | "auto"; size?: keyof typeof SIZE; /** what stands after it: a token's name */ unit?: ReactNode; /** it blinks its colour when it moves */ live?: boolean; testid?: string; className?: string }> = ({ kind, v, tone, size = "body", unit, live, testid, className = "", dp, signed, short, whole }) => {
  const o = { dp, signed, short, whole }, box = useRef<HTMLSpanElement>(null), last = useRef(v);
  useEffect(() => {
    const was = last.current; last.current = v;
    if (!live || v == null || was == null || v === was || !box.current) return;
    const el = box.current, cls = v > was ? "k-up" : "k-down";
    el.classList.remove("k-up", "k-down"); void el.offsetWidth; el.classList.add(cls);
    const t = setTimeout(() => el.classList.remove(cls), 320);
    return () => clearTimeout(t);
  }, [v, live]);
  if (v === undefined) return <Skeleton testid={testid} className={`${SIZE[size]} ${className}`} w={kind === "money" ? "8ch" : "6ch"} />;
  const dir = tone === "auto" || (tone === undefined && (kind === "change" || signed)) ? directionOf(kind, v, o) : 0, text = figureText(kind, v, o);
  const color = dir > 0 ? "text-long" : dir < 0 ? "text-short" : tone && tone !== "auto" ? toneCls(tone) : "";
  return <span ref={box} data-testid={testid} className={`fig whitespace-nowrap ${SIZE[size]} ${color} ${className}`} aria-label={/[₀-₉]/.test(text) ? pricePlain(typeof v === "bigint" ? Number(v) / 1e6 : v) : undefined} role={/[₀-₉]/.test(text) ? "text" : undefined}>{text}{unit ? <span className="font-sans tracking-normal text-soft"> {unit}</span> : null}</span>;
};

/** facts under each other: what it is on the left, the figure on the right. `sub` stands beside the figure, quieter */
export const Facts: FC<{ children: ReactNode; /** parted from what stands above it */ boxed?: boolean; testid?: string; className?: string }> = ({ children, boxed, testid, className = "" }) => (
  <dl data-testid={testid} className={`grid gap-[5px] ${boxed ? "border-t border-line pt-2.5" : ""} ${className}`}>{children}</dl>
);
export const Fact: FC<{ label: ReactNode; children: ReactNode; sub?: ReactNode; tone?: Tone; help?: ReactNode; testid?: string }> = ({ label, children, sub, tone, help, testid }) => (
  <div className="flex min-w-0 items-baseline justify-between gap-3">
    <dt className="flex shrink-0 items-center gap-1 text-soft">{label}{help ? <Help label={typeof label === "string" ? label : "this figure"}>{help}</Help> : null}</dt>
    <dd className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 text-right"><span data-testid={testid} className={`fig text-cell font-medium ${toneCls(tone)}`}>{children}</span>{sub ? <span className="fig text-cell text-soft">{sub}</span> : null}</dd>
  </div>
);

/** a figure under its label, in a row of them: the strip over the chart, the head of a page */
export const Stat: FC<{ label: ReactNode; children: ReactNode; help?: ReactNode; testid?: string; className?: string }> = ({ label, children, help, testid, className = "" }) => (
  <div className={`shrink-0 whitespace-nowrap ${className}`}>
    <div className={`flex items-center gap-1 ${labelCls}`}>{label}{help ? <Help label={typeof label === "string" ? label : "this figure"}>{help}</Help> : null}</div>
    <div data-testid={testid} className="fig text-cell font-medium">{children}</div>
  </div>
);

/**
 * One figure with its label: `size` lg for the one that matters most on a page. `value` undefined = still loading (a bar of the same height, so nothing jumps); null = not known.
 * `sub` is one short line under it.
 */
export const StatTile: FC<{ label: ReactNode; value: ReactNode | null | undefined; sub?: ReactNode; tone?: Tone; size?: "lg" | "md" | "sm"; help?: ReactNode; testid?: string; className?: string }> = ({ label, value, sub, tone, size = "md", help, testid, className = "" }) => {
  const s = size === "lg" ? SIZE.hero : size === "md" ? "text-xl font-medium" : "text-lead leading-6 font-medium";
  return (
    <div className={`min-w-0 ${className}`}>
      <div className={`flex items-center gap-1 ${labelCls}`}>{label}{help ? <Help label={typeof label === "string" ? label : "this figure"}>{help}</Help> : null}</div>
      <div className={`fig mt-0.5 ${s} ${toneCls(tone)}`}>{value === undefined ? <Skeleton testid={testid} w="5ch" /> : <span data-testid={testid}>{value ?? "–"}</span>}</div>
      {sub ? <div className="mt-0.5 text-[12px] leading-4 text-soft">{sub}</div> : null}
    </div>
  );
};

/** money of an older page, with a sign and its colour. New pages: Figure kind="money" signed */
export const Amount: FC<{ v: bigint | null | undefined; /** no colour and no plus: a sum that is held, not won */ plain?: boolean; testid?: string; className?: string }> = ({ v, plain, testid, className = "" }) => {
  const dir = plain ? 0 : directionOf("money", v ?? null);
  return <span data-testid={testid} className={`fig ${className}`} style={{ color: dir > 0 ? "var(--long)" : dir < 0 ? "var(--short)" : undefined }}>{v == null ? "–" : figureText("money", v, { signed: !plain })}</span>;
};
