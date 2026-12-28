"use client";
import type { FC, ReactNode } from "react";

/** a block of a page, parted from the one above by a line: a title that can be read, a count beside it, and what can be done with all of it on the right. `bare`: without that line, for a block that has nothing to show now */
export const Card: FC<{ title?: ReactNode; count?: number; right?: ReactNode; children: ReactNode; testid?: string; id?: string; className?: string; bare?: boolean; /** 12 px inside. Without: a table or a list goes to the edge */ pad?: boolean }> = ({ title, count, right, children, testid, id, className = "", bare, pad }) => (
  <section id={id} data-testid={testid} className={`min-w-0 scroll-mt-16 ${bare ? "" : "border-t border-line"} ${className}`}>
    {title || right ? (
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 pb-1.5 pt-3">
        <h2 className="flex items-center gap-2 text-lead font-semibold text-ink">{title}{count ? <span className="fig text-body font-normal text-soft">{count}</span> : null}</h2>
        {right}
      </div>
    ) : null}
    {pad ? <div className={`px-4 pb-4 ${title || right ? "" : "pt-4"}`}>{children}</div> : children}
  </section>
);

/** the frame of a page that is not the terminal: its title, what can be done with all of it, its blocks. `width` text for reading and forms, else all there is. Never in the middle: every page begins where the header begins */
export const Page: FC<{ title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; width?: "text" | "full"; testid?: string }> = ({ title, sub, actions, children, width, testid }) => (
  <div data-testid={testid} data-engine="lean" className={`w-full pb-10 max-md:pb-4 ${width === "text" ? "max-w-[760px]" : "max-w-[1920px]"}`}>
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-4 pb-4 pt-6 max-md:pt-4">
      <div className="min-w-0"><h1 className="[overflow-wrap:anywhere] text-title font-semibold tracking-[-0.02em] text-ink max-md:text-price">{title}</h1>{sub ? <p className="mt-1 max-w-2xl text-soft">{sub}</p> : null}</div>
      {actions ? <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
    {/* a line that stands alone on the page keeps the edge of the blocks */}
    <div className="flex flex-col [&>[role=alert]]:px-4 [&>[role=note]]:px-4">{children}</div>
  </div>
);
