"use client";
/** Why a token cannot have a market, or that it could not be checked: first the one line that counts, then the reason in a few words. The same beside a search result and in the launch panel. */
import type { FC } from "react";
import { Button } from "../kit";
import { readRefusal } from "@/lib/feeds/refusal";

export const NO_MARKET = "A market can't be created for this token right now", UNCHECKED = "We could not check this token. Try again";
export const Refusal: FC<{ reasons: readonly string[]; /** the reason that matters most and no other: beside a search result */ first?: boolean; /** asks once more; where there is none the row itself is pressed */ again?: () => void; testid?: string; className?: string }> = ({ reasons: all, first, again, testid, className = "" }) => {
  const r = readRefusal(all);
  return (
    <div data-testid={testid} data-refused={!r.unfinished} role="alert" className={className}>
      <p className={`font-semibold ${r.unfinished ? "text-warn" : "text-short"}`}>{r.unfinished ? UNCHECKED : NO_MARKET}.</p>
      {r.unfinished ? null : r.reasons.slice(0, first ? 1 : undefined).map((x, i) => <p key={x} className="text-ink">{i ? "Also: " : "Reason: "}{x}</p>)}
      {r.notes.map((x) => <p key={x} className="text-soft">{x}</p>)}
      {r.unfinished && again ? <Button className="mt-1.5" data-testid="launch-check-again" onClick={again}>Try again</Button> : null}
    </div>
  );
};
