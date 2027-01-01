"use client";

/** /developers on the Lean engine: this deployment's programs (name, what each does, id, source), quote mint, the public indexer, the SDK and the source repositories. */
import useSWR from "swr";
import { indexerUrl } from "@/components/lean/HistoryPanel";
import { leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { BUILT_ON, OUR_REPOS, PROGRAMS, programKey, SDK_URL, sourceUrl, type Repo } from "@/lib/engine/program-list";
import { AddressLine, Card, DataTable, Page, type Column } from "../../kit";
import { useLeanApp } from "../LeanAppProvider";
import { DeploymentGate, explorerAddr } from "../ui";

const ENDPOINTS: { path: string; what: string }[] = [
  { path: "/lean/trades?trader=&market=&limit=", what: "Fills, liquidations and wind-down closes, newest first. Filter by trader wallet and market address." },
  { path: "/lean/markets", what: "Markets the indexer knows about." },
  { path: "/lean/events?actor=&market=&kind=&limit=", what: "Raw on-chain events (deposits, withdrawals, liquidations and more), newest first." },
];

interface Manifest { programs?: Record<string, { id?: unknown; sha256?: unknown }>; release?: { set?: unknown } }
type Program = { name: string; id: string; sha256?: unknown };

/** old ids that stay in a manifest for reading old accounts: never listed */
const LEGACY = /legacy|_v\d/i;

/** every program the manifest names but the replaced ones, its release set first and in that order */
function releasePrograms(m: Manifest): Program[] {
  const all = m.programs ?? {}, set = Array.isArray(m.release?.set) ? m.release.set.filter((n): n is string => typeof n === "string") : [];
  const names = [...new Set([...set, ...Object.keys(all)])];
  return names.flatMap((name) => { const id = all[name]?.id; return !LEGACY.test(name) && typeof id === "string" ? [{ name, id, sha256: all[name]?.sha256 }] : []; });
}

const linkCls = "relative rounded-[2px] text-act underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:underline";

const COLUMNS: Column<Program>[] = [
  { id: "name", label: "Program", phone: "lead", cell: (p) => {
    const about = PROGRAMS[programKey(p.name)];
    return (
      <span className="block whitespace-normal py-1.5">
        <span data-testid="lean-dev-program-title" className="block font-semibold text-ink">{about?.title ?? p.name}</span>
        {about ? <span data-testid="lean-dev-program-what" className="block text-label text-soft">{about.what}{about.changed && about.changed.sha256 === p.sha256 ? <> <a data-testid="lean-dev-changed" className={linkCls} href={about.changed.url} target="_blank" rel="noreferrer">{about.changed.words}</a></> : null}</span> : null}
      </span>
    );
  } },
  { id: "id", label: "Program id", align: "left", phone: "foot", width: "23rem", cell: (p) => <span className="fig whitespace-normal break-all text-label text-soft">{p.id}</span> },
  { id: "links", label: "", phone: "side", cell: (p) => {
    const src = sourceUrl(p.name, p.sha256);
    return (
      <span className="inline-flex flex-col items-end gap-3 py-1.5 md:flex-row md:items-center">
        <AddressLine address={p.id} label="Id" bare />
        {src ? <a data-testid="lean-dev-source" className={`text-[12px] ${linkCls}`} href={src} target="_blank" rel="noreferrer">Source ↗</a> : null}
      </span>
    );
  } },
];

const Repos = ({ list }: { list: readonly Repo[] }) => (
  <ul>
    {list.map((r) => (
      <li key={r.url} data-testid="lean-dev-repo" className="border-t border-line px-3 py-2.5">
        <a className="break-all text-act underline-offset-4 hover:underline" href={r.url} target="_blank" rel="noreferrer">{r.name} ↗</a>
        <div className="text-label text-soft">{r.what}</div>
      </li>
    ))}
  </ul>
);

export default function LeanDevelopers() {
  const app = useLeanApp();
  const base = indexerUrl();
  // the full program list lives in the public deployment manifest (inline first, as the adapter reads it); the adapter's info only carries the core ones
  const inline = leanDeploymentInline(), url = leanDeploymentUrl();
  const man = useSWR(inline ? "lean-manifest-inline" : (url ?? null), async () => (inline ? JSON.parse(inline) : await (await fetch(url!)).json()) as Manifest, { revalidateOnFocus: false });
  const fromManifest = man.data ? releasePrograms(man.data) : [];
  const programs = fromManifest.length ? fromManifest : man.isLoading ? undefined : Object.entries(app.info?.programs ?? {}).flatMap(([name, k]) => (k ? [{ name, id: k.toBase58() }] : []));
  const mint = app.info?.quoteMint.toBase58();
  return (
    <Page testid="lean-developers-page" title="Build on Percolator" sub="Programs, source code, test token and public data of this deployment.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        <Card title={`Programs${app.info?.cluster ? ` (${app.info.cluster})` : ""}`} testid="lean-dev-programs">
          <DataTable label="Programs" rows={programs} columns={COLUMNS} rowKey={(p) => p.name} rowTestid="lean-dev-program" rowProps={(p) => ({ "data-name": p.name })}
            empty={<p className="px-3 pb-3 text-soft">No program ids in this deployment.</p>} />
        </Card>
        <Card title="Quote token" testid="lean-dev-mint" pad>
          <p className="text-soft">Test USDC ({app.info?.quoteDecimals ?? 6} decimals), the collateral for every market.</p>
          {mint ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <a data-testid="lean-dev-mint-link" className="fig min-w-0 break-all py-2 text-ink hover:text-act" href={explorerAddr(mint)} target="_blank" rel="noreferrer">{mint}</a>
              <AddressLine address={mint} label="Mint" bare />
            </div>
          ) : null}
        </Card>
        <Card title="Public indexer" testid="lean-dev-indexer" pad>
          {base ? <p className="text-soft">Read-only JSON over HTTP at <span data-testid="lean-dev-indexer-url" className="fig break-all text-ink">{base}</span></p> : <p className="text-soft">No indexer is configured for this build.</p>}
          <ul className="mt-3 space-y-2">
            {ENDPOINTS.map((e) => (
              <li key={e.path} data-testid="lean-dev-endpoint">
                <code className="fig break-all text-ink">GET {e.path}</code>
                <div className="text-label text-soft">{e.what}</div>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="SDK" testid="lean-dev-sdk" pad>
          <p className="text-soft">TypeScript client: <code className="fig text-ink">@percolator/lean</code>, used with the program ids above. It is not on npm yet: <a className="text-act underline" href={SDK_URL} target="_blank" rel="noreferrer">take it from its source</a>. Beta on a test network, not audited.</p>
        </Card>
        <Card title="Source" testid="lean-dev-repos">
          <Repos list={OUR_REPOS} />
          <h3 className="border-t border-line px-3 pt-3 text-label text-soft">Built on</h3>
          <Repos list={BUILT_ON} />
        </Card>
      </DeploymentGate>
    </Page>
  );
}
