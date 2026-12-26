/** What a market made by our launcher has in common: the terms that Core and the launcher fix. The transactions of a launch are token-launch/plans.ts */
import { fundingCfg, companions } from "@percolator/lean";
import { FUNDING_FADE_SLOTS, MAX_FUNDING_BPS } from "./token-costs";

export type LauncherCfg = ReturnType<typeof companions.launcher.parseLauncherCfg>;
/** Core Layout MAX_OI (POS_SCALE units). */
export const CORE_MAX_OI = 10_000_000_000_000n;

/**
 * Funding moves at most 5 bps per 8 h from one side to the other, and fades after the last trade: every price update takes (slots since the one before) / FUNDING_FADE_SLOTS off what is
 * left. Without that (0) one small trade sets who pays until somebody else trades (percolator-lean#20). FUNDING_FADE_SLOTS says why it is that many.
 */
export const FUNDING_CFG = fundingCfg(MAX_FUNDING_BPS, FUNDING_FADE_SLOTS);

/** The fee split the launcher applies to every trade fee of a launched market (cfg snapshot -> record). Remainder goes to the creator. */
export const feeSplit = (cfg: Pick<LauncherCfg, "protocolBps" | "bufferBps">) => ({ protocolBps: cfg.protocolBps, bufferBps: cfg.bufferBps, creatorBps: 10_000n - cfg.protocolBps - cfg.bufferBps });
