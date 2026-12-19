"use client";

import type { FC } from "react";

/** The one wording for an add-on whose old on-chain flow cannot run against the current companion interface. No builder sits behind it. */
export const DEFERRED_TEXT = "Not available at this revision, see review-status.";

export const DeferredPanel: FC<{ addon: string; title: string; why: string }> = ({ addon, title, why }) => (
  <div data-testid={`deferred-${addon}`} data-state="deferred" role="note" className="flex flex-col gap-1">
    <h2 className="text-[16px] font-semibold">{title}</h2>
    <p className="text-[13px]">{DEFERRED_TEXT}</p>
    <p className="text-[12px] text-[var(--text-muted)]">{why}</p>
  </div>
);
