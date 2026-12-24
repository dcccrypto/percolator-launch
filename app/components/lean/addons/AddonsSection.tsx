"use client";

/**
 * The add-on flows on the Lean page: create a market through our launcher, Earn tranches, buffer-pool stake, position NFTs,
 * buffer deposits, funding + leverage limits. The long-tail vault has no flow in this app (its security review is not accepted): when the manifest lists it, a "not available" note. Each panel needs only the add-on context; a panel whose add-on is not in this deployment's
 * manifest is not rendered (never faked). `data-testid`s: lean-addons, lean-addon-<name>.
 */
import type { FC } from "react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";
import { CreateMarketPanel } from "./CreateMarketPanel";
import { EarnTranchePanel } from "./EarnTranchePanel";
import { StakePanel } from "./StakePanel";
import { PositionNftPanel } from "./PositionNftPanel";
import { BufferTranchePanel } from "./BufferTranchePanel";
import { DeferredPanel } from "./DeferredPanel";
import { MarketLimitsPanel } from "./MarketLimitsPanel";
import { ADDON_REVIEWS, clearedForRealFunds, notPlainlyPassed, reviewFor } from "@/lib/engine/addons/review-status";

const box = "rounded-sm border border-[var(--border)] p-4";

const stateText = { "not-passed": "security review not passed", "passed-with-notes": "reviewed, fixes pending recheck", "beta-accepted": "reviewed, not a plain pass, accepted for the beta", passed: "security review passed", "no-custom-program": "no program of ours" } as const;

/** one line above each panel: where the add-on's security review stands (the programs run on a test network only) */
const Review: FC<{ addon: string }> = ({ addon }) => {
  const r = reviewFor(addon);
  return r ? <p data-testid={`lean-review-${addon}`} data-state={r.state} className="mt-1 text-[12px] text-[var(--text-muted)]">Test network only · {stateText[r.state]} ({r.note})</p> : null;
};

/** the tradable-markets list (Market limits cards); the page puts it first on a launcher deployment whose core table is empty */
export const LimitsSection: FC<{ ctx: AddonsContext }> = ({ ctx }) => <section data-testid="lean-addon-limits" className={box}><Review addon="limits" /><MarketLimitsPanel ctx={ctx} /></section>;
export const hasLimits = (caps: AddonCapabilities): boolean => !!(caps.leverageLimits || caps.funding);

export const AddonsSection: FC<{ ctx: AddonsContext; caps: AddonCapabilities; skipLimits?: boolean }> = ({ ctx, caps, skipLimits }) => (
  <div data-testid="lean-addons" className="flex flex-col gap-4">
    {!clearedForRealFunds() ? (
      <p data-testid="lean-addons-beta" role="note" className={box}>
        Add-ons are in beta on a test network. {notPlainlyPassed().length} of {ADDON_REVIEWS.length} have not passed their security review yet, so do not use them with real funds.
      </p>
    ) : null}
    {!skipLimits && hasLimits(caps) ? <LimitsSection ctx={ctx} /> : null}
    {caps.createMarket ? <section data-testid="lean-addon-create-market" className={box}><Review addon="launcher" /><CreateMarketPanel ctx={ctx} /></section> : null}
    {caps.earnTranches ? <section data-testid="lean-addon-earn" className={box}><Review addon="earn" /><EarnTranchePanel ctx={ctx} /></section> : null}
    {caps.stake ? <section data-testid="lean-addon-stake" className={box}><Review addon="stake" /><StakePanel ctx={ctx} /></section> : null}
    {caps.bufferTranche ? <section data-testid="lean-addon-buffer" className={box}><Review addon="bufferTranche" /><BufferTranchePanel ctx={ctx} /></section> : null}
    {caps.custody ? <section data-testid="lean-addon-custody" className={box}><Review addon="custody" /><PositionNftPanel ctx={ctx} /></section> : null}
    {caps.longTailVaultListed ? (
      <section data-testid="lean-addon-ltv" className={box}>
        <Review addon="ltv" />
        <DeferredPanel addon="ltv" title="Long-tail vault" why="Its security review has not been accepted, so this app does not offer it." />
      </section>
    ) : null}
  </div>
);
