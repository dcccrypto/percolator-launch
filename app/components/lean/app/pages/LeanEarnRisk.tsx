"use client";

/** /earn/risk on a Lean build: the known risks in plain words (text in LeanEarnRiskText.ts). */
import Link from "next/link";
import { PageShell, Panel } from "../ui";
import { READ_FIRST, RISK_SECTIONS } from "./LeanEarnRiskText";

export default function LeanEarnRisk() {
  return (
    <PageShell testid="lean-risk-page" eyebrow="RISK" title={<><span className="font-normal">Risk </span>disclosures</>} subtitle="What can go wrong, in plain words.">
      <div data-testid="lean-risk-read-first" role="note" className="rounded-sm border px-4 py-3 text-[13px] text-[var(--text)]" style={{ borderColor: "color-mix(in srgb, var(--warning) 40%, transparent)" }}>{READ_FIRST}</div>
      {RISK_SECTIONS.map((s, si) => (
        <Panel key={s.title} testid={`lean-risk-section-${si + 1}`} title={s.title}>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-[13px] leading-relaxed text-[var(--text-secondary)]">{s.items.map((t) => <li key={t}>{t}</li>)}</ul>
        </Panel>
      ))}
      <p className="text-[12px] text-[var(--text-dim)]">The full engine rules are in <a className="underline" href="https://github.com/dcccrypto/percolator-lean" target="_blank" rel="noreferrer noopener">percolator-lean</a>. Back to <Link href="/markets" className="underline">Markets</Link>.</p>
    </PageShell>
  );
}
