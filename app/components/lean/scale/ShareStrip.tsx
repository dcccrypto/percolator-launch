"use client";
/** Where the money is: one bar whose parts are true to size, and under it each part by name, in columns of the same width, so that a small part has room for its figure. */
import type { FC, ReactNode } from "react";
import { moneyText } from "../kit/figures";
import { Skeleton } from "../kit/state";

export interface SharePart { id: string; label: ReactNode; /** null: could not be read. undefined: on its way */ v: bigint | null | undefined; /** one line under the figure */ sub?: ReactNode; testid?: string }
const TONE = ["bg-rule-ink/75", "bg-rule-you", "bg-rule-soft/60", "bg-rule-soft/30"] as const;
/** the parts in 1/10,000 of what is known and above nothing */
export function sharesOf(parts: readonly { v: bigint | null | undefined }[]): number[] {
  const sum = parts.reduce((a, p) => a + (p.v && p.v > 0n ? p.v : 0n), 0n);
  return parts.map((p) => (p.v && p.v > 0n && sum > 0n ? Number((p.v * 10_000n) / sum) / 100 : 0));
}
export const ShareStrip: FC<{ parts: readonly SharePart[]; label: string; testid?: string; /** the bar itself */ barTestid?: string }> = ({ parts, label, testid, barTestid }) => {
  // with a part that is not known the lengths would be wrong: then there is no bar, and the figures stand alone
  const known = parts.every((p) => p.v !== null && p.v !== undefined), share = known ? sharesOf(parts) : parts.map(() => 0), some = share.some((x) => x > 0);
  const idOf = (p: SharePart) => p.testid ?? (testid ? `${testid}-${p.id}` : undefined);
  return (
    <div data-testid={testid} role="group" aria-label={label} className="bg-rule pt-4 text-rule-ink">
      {/* inside the strip, not at its edge: the darkest part would melt into a dark page */}
      <div aria-hidden="true" data-testid={some ? barTestid : undefined} className="mx-4 flex h-2 gap-px bg-rule-far">{parts.map((p, i) => (share[i]! > 0 ? <span key={p.id} data-part={p.id} className={`min-w-[2px] ${TONE[i % 4]}`} style={{ flex: `${share[i]} 0 0` }} /> : null))}</div>
      <dl className={`grid gap-3 px-4 py-3 ${parts.length === 3 ? "max-md:grid-cols-3" : "max-md:grid-cols-2"} md:auto-cols-fr md:grid-flow-col`}>
        {parts.map((p, i) => (
          <div key={p.id} className="min-w-0">
            <dt className="flex items-center gap-1.5 text-label text-rule-soft"><span aria-hidden="true" className={`h-2.5 w-[3px] shrink-0 ${TONE[i % 4]}`} />{p.label}</dt>
            <dd className={`fig mt-0.5 text-lead font-semibold ${/* a million beside two others on a phone */ (p.v ?? 0n) >= 1_000_000_000_000n ? "max-md:text-label" : ""}`}>{p.v === undefined ? <Skeleton testid={idOf(p)} w="7ch" /> : <span data-testid={idOf(p)}>{moneyText(p.v)}</span>}</dd>
            {p.sub ? <dd className="mt-0.5 text-label text-rule-soft">{p.sub}</dd> : null}
          </div>
        ))}
      </dl>
    </div>
  );
};
