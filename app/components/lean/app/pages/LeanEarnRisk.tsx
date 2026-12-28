"use client";

/** /earn/risk on a Lean build: the known risks in plain words (text in LeanEarnRiskText.ts). */
import { Link } from "@/components/lean/kit/link";
import { PageShell, Panel } from "../ui";
import { READ_FIRST, RISK_SECTIONS } from "./LeanEarnRiskText";

export default function LeanEarnRisk() {
  return (
    <PageShell testid="lean-risk-page" title="Risks" subtitle="What can go wrong, in plain words.">
      <div data-testid="lean-risk-read-first" role="note" className="rounded-panel border border-warn/40 bg-panel p-3 text-ink">{READ_FIRST}</div>
      {RISK_SECTIONS.map((s, si) => (
        <Panel key={s.title} testid={`lean-risk-section-${si + 1}`} title={s.title}>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-soft">{s.items.map((t) => <li key={t}>{t}</li>)}</ul>
        </Panel>
      ))}
      <p className="text-soft">The full engine rules are in <a className="underline" href="https://github.com/dcccrypto/percolator-lean" target="_blank" rel="noreferrer noopener">percolator-lean</a>. Back to <Link href="/markets" className="underline">Markets</Link>.</p>
    </PageShell>
  );
}
