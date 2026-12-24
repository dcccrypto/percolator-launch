"use client";

/**
 * /stake on the Lean engine = Toly's InsuranceModule buffer pool (StakePanel), when this deployment has it. The legacy percolator-stake program
 * is not in the v2.2 release set. Without the pool the page says so and points at Buffer deposits on /earn.
 */
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/Button";
import { StakePanel } from "@/components/lean/addons/StakePanel";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useStake } from "@/hooks/lean/addons/useStake";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useLeanApp } from "../LeanAppProvider";
import { DeploymentGate, Empty, Notice, PageShell, Panel } from "../ui";
import { ReviewLine } from "./LeanEarn";

const NotOffered = () => (
  <Empty testid="lean-stake-unavailable" title="Staking is not offered in this beta">
    This deployment has no buffer pool to stake into. To back a market&apos;s loss buffer, use <Link className="underline" href="/earn" data-testid="lean-stake-earn-link">Buffer deposits on Earn</Link>.
  </Empty>
);

/** the pool list decides: pools found -> the panel with its risk text; none (or unreadable for good) -> the not-offered page */
const Pools = ({ ctx }: { ctx: AddonsContext }) => {
  const w = useWalletCompat();
  const s = useStake(ctx, w.publicKey);
  if (s.views && s.views.length === 0) return <NotOffered />;
  return (
    <Panel testid="lean-stake-section" title="Buffer pools">
      <div className="flex flex-col gap-3">
        <ReviewLine addon="stake" />
        <div className="rounded-sm border border-[var(--border)] px-3 py-2">
          <p data-testid="lean-stake-risk" className="text-[12px] text-[var(--text-secondary)]">Staked funds can be lost if a market&apos;s losses use up the creator&apos;s stake, bonds and Earn deposits.</p>
        </div>
        <StakePanel ctx={ctx} />
      </div>
    </Panel>
  );
};

export default function LeanStake() {
  const app = useLeanApp();
  const { caps, ctx } = app.addons;
  return (
    <PageShell testid="lean-stake-page" eyebrow="STAKE" title={<><span className="font-normal">Stake in a </span>buffer pool</>}
      subtitle="Stake test USDC into a market's buffer pool and take the first loss on that market's bad debt."
      actions={<ButtonLink href="/earn" size="sm">Earn</ButtonLink>}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {app.addons.error ? <Notice tone="error" testid="lean-stake-addons-error">{app.addons.error} It retries on its own.</Notice> : null}
        {!app.addons.loaded && !app.addons.error ? <div data-testid="lean-stake-loading" className="h-32 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" /> : null}
        {app.addons.loaded && !(caps?.stake && ctx) ? <NotOffered /> : null}
        {caps?.stake && ctx ? <Pools ctx={ctx} /> : null}
      </DeploymentGate>
    </PageShell>
  );
}
