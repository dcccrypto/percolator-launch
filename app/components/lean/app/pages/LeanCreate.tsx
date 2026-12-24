"use client";

/** /create on the Lean engine: the launch panel (2 approvals, resumable). */
import { reviewFor, STATE_TEXT } from "@/lib/engine/addons/review-status";
import { CreateMarketPanel } from "../../addons/CreateMarketPanel";
import { useLeanApp } from "../LeanAppProvider";
import { DeploymentGate, Notice, PageShell } from "../ui";

export default function LeanCreate() {
  const app = useLeanApp();
  const review = reviewFor("launcher");
  const { ctx, caps } = app.addons;
  return (
    <PageShell testid="lean-create-page" eyebrow="LAUNCH" title={<><span className="font-normal">Launch a </span>Market</>} subtitle="Pick a token, set the dials, launch.">
      <DeploymentGate error={app.error} ready={!!app.adapter && app.addons.loaded}>
        {!ctx || !caps?.createMarket ? <Notice tone="warn" testid="lean-create-unavailable">Market creation is not available right now.</Notice> : (
          <div data-testid="lean-create-panel">
            <CreateMarketPanel ctx={ctx} />
            {review ? <details data-testid="lean-create-review" data-state={review.state} className="mt-4 text-[12px] text-[var(--text-secondary)]"><summary className="cursor-pointer">Launcher: {STATE_TEXT[review.state]}. Test network only.</summary><p className="mt-2 max-w-[75ch]">{review.note}</p></details> : null}
          </div>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
