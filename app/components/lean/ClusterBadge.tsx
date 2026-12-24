/** Which cluster this build talks to, always visible on the Lean page: DEVNET (test money), MAINNET-BETA (real money), LOCAL (a loopback validator). */
import { FC } from "react";
import { leanCluster, type LeanCluster } from "@/lib/engine/cluster";

const LABEL: Record<LeanCluster, string> = { devnet: "DEVNET", "mainnet-beta": "MAINNET-BETA", local: "LOCAL" };

export const ClusterBadge: FC<{ cluster?: LeanCluster }> = ({ cluster }) => {
  let c: LeanCluster;
  try { c = cluster ?? leanCluster(); } catch { return <span data-testid="lean-cluster-badge" data-cluster="invalid" className="rounded-sm border border-red-500 px-2 py-0.5 text-[11px] font-semibold text-red-500">CLUSTER CONFIG ERROR</span>; }
  const real = c === "mainnet-beta";
  return (
    <span data-testid="lean-cluster-badge" data-cluster={c} title={real ? "Real funds" : "Test funds only"}
      className={`rounded-sm border px-2 py-0.5 text-[11px] font-semibold ${real ? "border-red-500 text-red-500" : "border-[var(--border)] text-[var(--text-muted)]"}`}>
      {LABEL[c]}
    </span>
  );
};
