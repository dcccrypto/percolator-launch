"use client";
/** What stands where something is on its way, is not there, or is wrong. */
import type { FC, ReactNode } from "react";
import { Icon, toneCls, type Tone } from "./base";

/** a bar in the place and at the size of what comes: `w` in ch follows the digits */
export const Skeleton: FC<{ w?: number | string; h?: number | string; round?: boolean; testid?: string; className?: string }> = ({ w = "100%", h, round, testid, className = "" }) => (
  <span data-testid={testid} role="img" aria-label="Loading" className={`inline-block max-w-full animate-pulse bg-line align-middle motion-reduce:animate-none ${round ? "rounded-full" : "rounded-[3px]"} ${h === undefined ? "h-[0.8em]" : ""} ${className}`} style={{ width: w, height: h }} />
);
/** rows on their way: the same height as what comes */
export const Rows: FC<{ n?: number; /** 40 for a table, 64 for a list with pictures */ h?: number; testid?: string }> = ({ n = 2, h = 64, testid }) => (
  <div data-testid={testid} aria-busy="true" aria-label="Loading" role="status">{Array.from({ length: n }, (_, i) => <div key={i} style={{ height: h }} className="flex items-center gap-3 border-t border-line px-4"><span className="animate-pulse rounded-full bg-line motion-reduce:animate-none" style={{ width: Math.min(32, h - 16), height: Math.min(32, h - 16) }} /><span className="h-3 w-32 animate-pulse rounded-[3px] bg-line motion-reduce:animate-none" /></div>)}</div>
);

/** nothing here: what would stand here in one line, and the next step. `mascot` where a whole page is empty */
export const Empty: FC<{ title: string; children?: ReactNode; action?: ReactNode; mascot?: boolean; testid?: string; className?: string }> = ({ title, children, action, mascot, testid, className = "" }) => (
  <div data-testid={testid} className={`flex flex-col items-center justify-center gap-1 px-4 py-8 text-center ${className}`}>
    {mascot ? <img src="/images/logo-icon.png" alt="" width={40} height={40} className="mb-2 opacity-80" /> : null}
    <h3 className="text-lead font-semibold text-ink">{title}</h3>
    {children ? <div className="max-w-sm text-soft">{children}</div> : null}
    {action ? <div className="mt-3">{action}</div> : null}
  </div>
);
/** nothing here yet, inside a page that has other things: one line and the next step */
export const NextStep: FC<{ children: ReactNode; action?: ReactNode; testid?: string }> = ({ children, action, testid }) => (
  <div data-testid={testid} className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-ink">{children}{action}</div>
);

/** one line that has to be read. warn: before money is lost; error: something did not work. The next step stands on the right */
export const Notice: FC<{ children: ReactNode; tone?: "info" | "warn" | "error"; action?: ReactNode; testid?: string; className?: string }> = ({ children, tone = "info", action, testid, className = "" }) => (
  <div data-testid={testid} data-obs={tone === "info" ? undefined : tone} role={tone === "error" ? "alert" : "note"} className={`flex items-start gap-2 py-1.5 ${tone === "warn" ? "text-warn" : tone === "error" ? "text-short" : "text-soft"} ${className}`}>
    {tone === "info" ? null : <Icon name="warn" className={`mt-px ${tone === "warn" ? "text-warn" : "text-short"}`} />}
    <div className="min-w-0 flex-1">{children}</div>{action}
  </div>
);

/** a state in one word with its dot: Healthy, Close, Not trading. The word says it, the colour helps */
export const StatusWord: FC<{ tone?: Tone; children: ReactNode; testid?: string; title?: string }> = ({ tone = "long", children, testid, title }) => (
  <span data-testid={testid} title={title} className="inline-flex items-center gap-1.5 whitespace-nowrap"><span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full bg-current ${toneCls(tone)}`} /><span className={tone === "long" || !tone ? "text-ink" : toneCls(tone)}>{children}</span></span>
);

/** a small frame around a word or a figure: Devnet, a filter, the money that is free */
export const Chip: FC<{ children: ReactNode; tone?: Tone; /** a word without a frame: leverage beside a name */ soft?: boolean; testid?: string; title?: string; className?: string }> = ({ children, tone, soft, testid, title, className = "" }) => (
  <span data-testid={testid} title={title} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${soft ? `text-label font-medium ${tone === "act" || !tone || tone === "dim" ? "text-soft" : toneCls(tone)}` : `h-7 rounded-panel border px-2.5 ${tone === "warn" ? "border-warn/35 text-warn" : `border-line ${toneCls(tone)}`}`} ${className}`}>{children}</span>
);
/** long and short with their colour, and the leverage beside it */
export const Side: FC<{ side: "long" | "short"; lever?: string | null; testid?: string }> = ({ side, lever, testid }) => (
  <span data-testid={testid} data-side={side} className={`inline-flex shrink-0 items-center gap-1 font-medium ${side === "long" ? "text-long" : "text-short"}`}>{side}{lever ? <span className="tabular-nums">{lever}</span> : null}</span>
);
