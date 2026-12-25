"use client";

/** The honest sentences next to stops, take profits and limit orders (resting.ts has the words; this places them). */
import type { FC } from "react";
import { Notice } from "@/components/lean/app/ui";
import { FIRES_WHEN, KEY_ENDS, REST_AWAY, REST_ONLY_REDUCES, STOP_NOT_GUARANTEE } from "@/lib/engine/addons/seat/resting";

export const KIND_NAME = { stop: "Stop loss", take: "Take profit", limit: "Limit order", order: "Limit order" } as const;

/** always visible next to a stop */
export const StopNote: FC<{ testid?: string }> = ({ testid = "rest-stop-note" }) => (
  <p data-testid={testid} className="text-[12px] leading-snug text-[var(--warning)]"><strong>A stop is not a guarantee.</strong> {STOP_NOT_GUARANTEE.replace(/^A stop is not a guarantee\.\s*/, "")}</p>
);

export const HowThisWorks: FC<{ stop?: boolean }> = ({ stop = true }) => (
  <details data-testid="rest-how" className="text-[12px] text-[var(--text-secondary)]">
    <summary className="cursor-pointer select-none py-1 pointer-coarse:min-h-11 pointer-coarse:py-3">How this works</summary>
    <ul className="mt-1 list-disc space-y-1 pl-5">
      {stop && <li>{REST_ONLY_REDUCES}</li>}
      <li>{FIRES_WHEN}</li>
      <li>{KEY_ENDS}</li>
      <li>{REST_AWAY}</li>
    </ul>
  </details>
);

/** the servers that hold resting orders are away: the orders stay on the page, and do not fire */
export const ServersAwayNote: FC<{ shown?: boolean }> = ({ shown = true }) => (
  <Notice tone="warn" testid="rest-away">
    <strong>Servers away: your orders will not fire.</strong> {REST_AWAY}{shown ? " The list below is the last one we saw." : ""}
  </Notice>
);
