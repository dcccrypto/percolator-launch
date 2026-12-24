"use client";

/** /developers on the Lean engine: this deployment's program ids, quote mint, the public indexer endpoints and the SDK. */
import { indexerUrl } from "@/components/lean/HistoryPanel";
import useSWR from "swr";
import { leanDeploymentUrl } from "@/lib/engine/config";
import { useLeanApp } from "../LeanAppProvider";

/** the v2.2 release set: 6 core programs + 6 companions; retired / superseded ids in the manifest (risk_controller_legacy, _v8c) are not listed */
const RELEASE_SET = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher", "percolator_vault", "launcher", "feed_relay", "risk_controller", "position_custody", "earn_tranche", "buffer_tranche"];
import { DeploymentGate, PageShell, Panel, explorerAddr, mono, tdCls, thCls } from "../ui";

const ENDPOINTS: { path: string; what: string }[] = [
  { path: "/lean/trades?trader=&market=&limit=", what: "Fills, liquidations and wind-down closes, newest first. Filter by trader wallet and market address." },
  { path: "/lean/markets", what: "Markets the indexer knows about." },
  { path: "/lean/events?actor=&market=&kind=&limit=", what: "Raw on-chain events (deposits, withdrawals, liquidations and more), newest first." },
];

export default function LeanDevelopers() {
  const app = useLeanApp();
  const base = indexerUrl();
  // the full program list lives in the public deployment manifest; the adapter's info only carries the core six
  const man = useSWR(leanDeploymentUrl() ?? null, async (u: string) => ((await (await fetch(u)).json()) as { programs?: Record<string, { id?: string }> }).programs ?? {}, { revalidateOnFocus: false });
  const fromManifest = Object.entries(man.data ?? {}).filter(([n, p]) => RELEASE_SET.includes(n) && typeof p.id === "string").map(([n, p]) => [n, p.id!] as const);
  const programs = (fromManifest.length ? fromManifest : Object.entries(app.info?.programs ?? {}).map(([n, k]) => [n, k.toBase58()] as const)).sort(([a], [b]) => RELEASE_SET.indexOf(a) - RELEASE_SET.indexOf(b));
  const mint = app.info?.quoteMint.toBase58();
  return (
    <PageShell testid="lean-developers-page" eyebrow="DEVELOPERS" title="Build on Percolator" subtitle="The programs, token and public data endpoints of this devnet deployment.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        <Panel title={`Programs${app.info?.cluster ? ` (${app.info.cluster})` : ""}`} testid="lean-dev-programs" pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px]">
              <thead><tr><th className={thCls}>Name</th><th className={thCls}>Program id</th></tr></thead>
              <tbody>
                {programs.map(([name, id]) => (
                  <tr key={name} data-testid="lean-dev-program" data-name={name} className="border-t border-[var(--border)]">
                    <td className={tdCls}>{name}</td>
                    <td className={tdCls} style={mono}><a className="break-all hover:text-[var(--accent-text)]" href={explorerAddr(id)} target="_blank" rel="noreferrer">{id}</a></td>
                  </tr>
                ))}
                {programs.length === 0 && <tr><td className={tdCls} colSpan={2}>No program ids in this deployment.</td></tr>}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Quote token" testid="lean-dev-mint">
          <p className="text-[13px] text-[var(--text-secondary)]">Test USDC ({app.info?.quoteDecimals ?? 6} decimals), the collateral for every market.</p>
          {mint ? <a data-testid="lean-dev-mint-link" className="mt-1 block break-all text-[13px] hover:text-[var(--accent-text)]" style={mono} href={explorerAddr(mint)} target="_blank" rel="noreferrer">{mint}</a> : null}
        </Panel>
        <Panel title="Public indexer" testid="lean-dev-indexer">
          {base ? <p className="text-[13px] text-[var(--text-secondary)]">Read-only JSON over HTTP at <span data-testid="lean-dev-indexer-url" style={mono}>{base}</span>.</p> : <p className="text-[13px] text-[var(--text-secondary)]">No indexer is configured for this build.</p>}
          <ul className="mt-3 space-y-2">
            {ENDPOINTS.map((e) => (
              <li key={e.path} data-testid="lean-dev-endpoint" className="text-[13px]">
                <code className="break-all text-[var(--text)]" style={mono}>GET {e.path}</code>
                <div className="text-[12px] text-[var(--text-secondary)]">{e.what}</div>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="SDK" testid="lean-dev-sdk">
          <p className="text-[13px] text-[var(--text-secondary)]">TypeScript client for the Lean programs: <code style={mono}>@percolator/lean</code>. Use the program ids above for this deployment. Beta software on a test network: not audited for production use.</p>
        </Panel>
      </DeploymentGate>
    </PageShell>
  );
}
