/** The SDK's CompanionClient for this app's add-on deployment (program ids + our launcher cfgs). */
import { CompanionClient, type CompanionDeployment } from "@percolator/lean";
import type { AddonsContext } from "./context";
import { ownCfgs } from "./deployment";

export function companionDeploymentOf(ctx: Pick<AddonsContext, "dep">): CompanionDeployment {
  const d = ctx.dep;
  return {
    programs: {
      launcher: d.launcher?.program, feedRelay: d.feedRelay, riskController: d.risk?.program,
    },
    launcherCfgs: d.launcher ? ownCfgs(d.launcher) : [],
  };
}
export const companionClient = (ctx: Pick<AddonsContext, "conn" | "dep">) => new CompanionClient(ctx.conn, companionDeploymentOf(ctx));
