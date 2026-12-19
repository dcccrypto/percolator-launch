/** The SDK's CompanionClient for this app's add-on deployment (program ids + canonical launcher cfg + gate cfg). */
import { CompanionClient, type CompanionDeployment } from "@percolator/lean";
import type { AddonsContext } from "./context";

export function companionDeploymentOf(ctx: Pick<AddonsContext, "dep">): CompanionDeployment {
  const d = ctx.dep;
  return {
    programs: {
      launcher: d.launcher?.program, feedRelay: d.feedRelay, riskController: d.risk?.program, positionCustody: d.custody?.program, betaGate: d.betaGate?.program,
    },
    launcherCfgs: d.launcher ? [d.launcher.cfg] : [],
    gateCfg: d.betaGate?.cfg ?? null,
  };
}
export const companionClient = (ctx: Pick<AddonsContext, "conn" | "dep">) => new CompanionClient(ctx.conn, companionDeploymentOf(ctx));
