"use client";

/**
 * The add-on flows on the Lean page: create a market through our launcher, Earn tranches, buffer-pool stake, position NFTs,
 * funding + leverage limits. Each panel needs only the add-on context; a panel whose add-on is not in this deployment's
 * manifest is not rendered (never faked). `data-testid`s: lean-addons, lean-addon-<name>.
 */
import type { FC } from "react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";
import { CreateMarketPanel } from "./CreateMarketPanel";
import { EarnTranchePanel } from "./EarnTranchePanel";
import { StakePanel } from "./StakePanel";
import { PositionNftPanel } from "./PositionNftPanel";
import { MarketLimitsPanel } from "./MarketLimitsPanel";

const box = "rounded-sm border border-[var(--border)] p-4";

export const AddonsSection: FC<{ ctx: AddonsContext; caps: AddonCapabilities }> = ({ ctx, caps }) => (
  <div data-testid="lean-addons" className="flex flex-col gap-4">
    {caps.leverageLimits || caps.funding ? <section data-testid="lean-addon-limits" className={box}><MarketLimitsPanel ctx={ctx} /></section> : null}
    {caps.createMarket ? <section data-testid="lean-addon-create-market" className={box}><CreateMarketPanel ctx={ctx} /></section> : null}
    {caps.earnTranches ? <section data-testid="lean-addon-earn" className={box}><EarnTranchePanel ctx={ctx} /></section> : null}
    {caps.stake ? <section data-testid="lean-addon-stake" className={box}><StakePanel ctx={ctx} /></section> : null}
    {caps.custody ? <section data-testid="lean-addon-custody" className={box}><PositionNftPanel ctx={ctx} /></section> : null}
  </div>
);
