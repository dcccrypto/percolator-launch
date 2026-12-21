import type { EngineInfo } from "@/lib/engine/types";

/** The quote mint and Core-side program ids the page signs against, in full, so a user can compare them with the published ones (audit M-1). */
export function DeploymentIds({ info }: { info: Pick<EngineInfo, "quoteMint" | "programs"> }) {
  return (
    <details data-testid="lean-ids" className="text-[12px] text-[var(--text-muted)]">
      <summary className="cursor-pointer">Programs and quote token this page signs against</summary>
      <ul className="mt-1 font-mono">
        <li data-testid="lean-id-quote">quote mint {info.quoteMint.toBase58()}</li>
        {Object.entries(info.programs ?? {}).map(([k, v]) => <li key={k} data-testid={`lean-id-${k}`}>{k} {v.toBase58()}</li>)}
      </ul>
    </details>
  );
}
