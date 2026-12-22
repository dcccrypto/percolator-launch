"use client";

/** /earn/risk on a Lean build: docs/lean-beta/risk-disclosures.md, ported as written (text in LeanEarnRiskText.ts). Labels PROVEN / TESTED / ASSUMED / UNRESOLVED / NOT CLAIMED and the spec links are kept. */
import { Fragment, type FC, type ReactNode } from "react";
import Link from "next/link";
import { PageShell, Panel, mono } from "../ui";
import { LINK_BASES, READ_FIRST, RISK_SECTIONS } from "./LeanEarnRiskText";

const TOKEN = /(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`|\*[^*\s][^*]*\*|\b(?:PROVEN|TESTED|ASSUMED|UNRESOLVED|NOT CLAIMED)\b)/g;
const LABEL_COLOR: Record<string, string> = { PROVEN: "var(--long)", TESTED: "var(--accent)", ASSUMED: "var(--warning)", UNRESOLVED: "var(--short)", "NOT CLAIMED": "var(--text-secondary)" };

const Inline: FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(TOKEN).map((t, i): ReactNode => {
      if (!t) return null;
      if (LABEL_COLOR[t]) return <span key={i} data-testid={`lean-risk-label-${t.toLowerCase().replace(" ", "-")}`} className="rounded-sm border px-1 text-[10px] font-semibold tracking-[0.06em]" style={{ ...mono, color: LABEL_COLOR[t], borderColor: "var(--border)" }}>{t}</span>;
      if (t.startsWith("**")) return <strong key={i} className="font-semibold text-[var(--text)]">{t.slice(2, -2)}</strong>;
      if (t.startsWith("`")) return <code key={i} className="text-[12px] text-[var(--text)]" style={mono}>{t.slice(1, -1)}</code>;
      if (t.startsWith("*")) return <em key={i}>{t.slice(1, -1)}</em>;
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t);
      if (m) return m[2].startsWith("http") ? <a key={i} href={m[2]} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] underline">{m[1]}</a> : <Fragment key={i}>{m[1]}</Fragment>;
      return <Fragment key={i}>{t}</Fragment>;
    })}
  </>
);

export default function LeanEarnRisk() {
  return (
    <PageShell testid="lean-risk-page" eyebrow="RISK" title={<><span className="font-normal">Risk </span>disclosures</>}
      subtitle="Every known limit of the Lean beta, one line each, with a link to where it is written. Labels: PROVEN = a kernel-checked theorem; TESTED = measured in a run, not proved; ASSUMED = taken from reading code or a third party, not checked; NOT CLAIMED = the source says it does not promise this.">
      <div data-testid="lean-risk-read-first" role="note" className="rounded-sm border px-4 py-3 text-[13px] text-[var(--text-secondary)]" style={{ borderColor: "color-mix(in srgb, var(--warning) 40%, transparent)" }}>
        <Inline text={READ_FIRST} />
      </div>
      <p data-testid="lean-risk-link-bases" className="text-[12px] text-[var(--text-dim)]"><Inline text={LINK_BASES.replace(/^Link bases: /, "Spec links go to percolator-lean at commit 00cc9e17. ")} /></p>
      {RISK_SECTIONS.map((s, si) => (
        <Panel key={s.title} testid={`lean-risk-section-${si + 1}`} title={s.title}>
          <ol className="flex flex-col gap-2.5">
            {s.items.map(([n, text]) => (
              <li key={n} data-testid={`lean-risk-item-${n}`} className="flex gap-3 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                <span className="w-6 shrink-0 text-right tabular-nums text-[var(--text-dim)]" style={mono}>{n}</span>
                <span><Inline text={text} /></span>
              </li>
            ))}
          </ol>
        </Panel>
      ))}
      <p className="text-[12px] text-[var(--text-dim)]">Guides: how people who add liquidity can lose money is also in the liquidity guide; the product screens are on <Link href="/earn" className="underline">Earn</Link>.</p>
    </PageShell>
  );
}
