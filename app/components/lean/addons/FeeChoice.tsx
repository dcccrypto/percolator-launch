"use client";

/**
 * Where the creator's share of the trading fees goes, chosen once at launch. "Loss buffer" launches the market under the deployment's second launcher config, whose split the program copies into the
 * market for good. "Liquidity" is the same market as "Your wallet": no program can add fees to the liquidity by itself, so My markets offers it with one press, and the words say so.
 */
import type { FC } from "react";
import type { FeeSplit, FeesTo } from "@/lib/engine/addons/launcher/earnings";
import { slotsToText } from "@/lib/engine/slot-time";
import { Help, labelCls, ring } from "@/components/lean/app/kit";

const pct = (bps: bigint) => `${Number(bps) / 100}%`;
const yours = (s: FeeSplit) => pct(10_000n - s.protocolBps - s.bufferBps);
const LABEL: Record<FeesTo, string> = { wallet: "My wallet", buffer: "Loss buffer", liquidity: "Liquidity" };
const ORDER: readonly FeesTo[] = ["wallet", "buffer", "liquidity"];
/** true of every loss buffer, and what somebody who gives their fees to one must know */
export const BUFFER_SHARED = "Everyone with money in the loss buffer shares it by the size of their part, and losses of traders are paid from it first. When the buffer is empty or the market has ended, this money goes to the protocol instead.";

/** the finished page: one line under the trading fee */
export const feesToLine = (to: FeesTo | undefined, split: FeeSplit): string =>
  to === "buffer" ? `${pct(split.bufferBps)} of it goes to the loss buffer, none to you` : to === "liquidity" ? `${yours(split)} of it is paid to your wallet: add it to your liquidity on My markets` : `${yours(split)} of it is yours, see My markets`;

export const FeeChoice: FC<{ value: FeesTo; onChange: (v: FeesTo) => void; /** the split of each kind of market, from the chain */ wallet: FeeSplit; buffer: FeeSplit; disabled?: boolean }> = ({ value, onChange, wallet, buffer, disabled }) => (
  <fieldset data-testid="fee-choice" data-value={value} disabled={disabled} className="min-w-0">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className={`flex items-center gap-1.5 ${labelCls}`} id="fee-choice-label">Your fees go to
        <Help label="where your share of the fees goes" testid="fee-choice-help">
          <span className="block space-y-1.5">
            <span className="block"><b>My wallet</b>: {yours(wallet)} of every trading fee is yours, paid by itself from $1.</span>
            <span className="block"><b>Loss buffer</b>: you are paid nothing. The buffer gets {pct(buffer.bufferBps)} of the fees instead of {pct(wallet.bufferBps)}, so it can carry larger losses before the market closes. {BUFFER_SHARED} Your own part can leave {slotsToText(buffer.bufDelay > buffer.bufCooldown ? buffer.bufDelay : buffer.bufCooldown)} after you ask.</span>
            <span className="block"><b>Liquidity</b>: paid to your wallet too. Nothing adds it by itself: on My markets one press does.</span>
          </span>
        </Help>
      </span>
      <span role="radiogroup" aria-labelledby="fee-choice-label" className="inline-flex flex-wrap rounded-[2px] border border-[var(--border)]">
        {ORDER.map((k) => (
          <label key={k} className={`relative flex min-h-10 cursor-pointer items-center px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--accent-text)] ${ring} ${value === k ? "bg-[var(--btn-primary-bg)] font-semibold text-[var(--btn-primary-text)]" : "text-[var(--text)]"} ${disabled ? "cursor-not-allowed opacity-60" : ""}`}>
            <input type="radio" name="fees-to" data-testid={`fee-choice-${k}`} className="sr-only" checked={value === k} onChange={() => onChange(k)} />{LABEL[k]}
          </label>
        ))}
      </span>
      {/* giving money away for good is said on the page, not behind a mark */}
      {value !== "wallet" && <span data-testid="fee-choice-said" role="status" className={`text-[13px] leading-5 ${value === "buffer" ? "text-[var(--warning)]" : "text-[var(--text-secondary)]"}`}>{value === "buffer" ? "No trading fees are paid to you. The spread still goes into your liquidity. Cannot be changed later." : "Paid to your wallet. You add it on My markets."}</span>}
    </div>
  </fieldset>
);
