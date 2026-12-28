"use client";

/** /earn/risk on a Lean build: the known risks in plain words (text in LeanEarnRiskText.ts). To be read: one column, no boxes. */
import { Link } from "@/components/lean/kit/link";
import { Card, Notice, Page } from "../../kit";
import { READ_FIRST, RISK_SECTIONS } from "./LeanEarnRiskText";

export default function LeanEarnRisk() {
  return (
    <Page testid="lean-risk-page" title="Risks" width="text">
      <Notice tone="warn" testid="lean-risk-read-first" className="px-4 pb-5 text-lead">{READ_FIRST}</Notice>
      {RISK_SECTIONS.map((s, si) => (
        <Card key={s.title} testid={`lean-risk-section-${si + 1}`} title={s.title} pad>
          <ul className="flex list-disc flex-col gap-2.5 pl-4 text-lead leading-[22px] text-soft marker:text-line-strong">{s.items.map((t) => <li key={t}>{t}</li>)}</ul>
        </Card>
      ))}
      <p className="border-t border-line px-4 py-4 text-soft">The full engine rules are in <a className="text-act hover:underline" href="https://github.com/dcccrypto/percolator-lean" target="_blank" rel="noreferrer noopener">percolator-lean</a>. Back to <Link href="/markets" className="text-act hover:underline">Markets</Link>.</p>
    </Page>
  );
}
