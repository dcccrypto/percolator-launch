"use client";
import type { FC, ReactNode } from "react";

/** a block of a page: a title that can be read, a count beside it, and what can be done with all of it on the right. `bare`: without its frame, for a block that has nothing to show now */
export const Card: FC<{ title?: ReactNode; count?: number; right?: ReactNode; children: ReactNode; testid?: string; id?: string; className?: string; bare?: boolean; /** 12 px inside. Without: a table or a list goes to the edge */ pad?: boolean }> = ({ title, count, right, children, testid, id, className = "", bare, pad }) => (
  <section id={id} data-testid={testid} className={`min-w-0 scroll-mt-16 ${bare ? "" : "rounded-panel bg-panel"} ${className}`}>
    {title || right ? (
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1.5">
        <h2 className="flex items-center gap-2 text-lead font-semibold text-ink">{title}{count ? <span className="fig text-body font-normal text-soft">{count}</span> : null}</h2>
        {right}
      </div>
    ) : null}
    {pad ? <div className={`px-3 pb-3 ${title || right ? "" : "pt-3"}`}>{children}</div> : children}
  </section>
);

/** the frame of a page that is not the terminal: its title, what can be done with all of it, its blocks 4 px apart. `width` text for reading and forms, page, full for figures */
export const Page: FC<{ title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; width?: "text" | "page" | "full"; testid?: string }> = ({ title, sub, actions, children, width = "page", testid }) => (
  <div data-testid={testid} data-engine="lean" className={`mx-auto w-full px-1 pb-6 max-md:pb-4 ${width === "text" ? "max-w-[760px]" : width === "full" ? "max-w-[1600px]" : "max-w-[1200px]"}`}>
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-3 pb-3 pt-4">
      <div className="min-w-0"><h1 className="font-display text-title font-medium text-ink">{title}</h1>{sub ? <p className="mt-0.5 max-w-2xl text-soft">{sub}</p> : null}</div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
    <div className="flex flex-col gap-1">{children}</div>
  </div>
);
