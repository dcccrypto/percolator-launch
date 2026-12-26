"use client";

/**
 * Small layout pieces for the Lean pages, in the app's existing design language (dark terminal look: `// EYEBROW`, display-font title,
 * hairline borders, mono numbers, `--long` / `--short` colours, the shared Button). No new tokens: everything reads globals.css.
 */
import { useEffect, useState, type FC, type ReactNode } from "react";
import Link from "next/link";
import { formatMarkPrice } from "@/lib/format";
import { formatUnits } from "@/lib/engine/units";
import { MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { ConnectButton } from "@/components/wallet/ConnectButton";

export const mono = { fontFamily: "var(--font-mono)" } as const;
export const display = { fontFamily: "var(--font-display)" } as const;

export const PageShell: FC<{ eyebrow?: string; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; testid?: string; /** true: 1280 px; "full": a page of figures, as wide as the trade page */ wide?: boolean | "full" }> = ({ eyebrow, title, subtitle, actions, children, testid, wide }) => (
  <div data-testid={testid} data-engine="lean" className="relative min-h-[calc(100dvh-48px)]">
    <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-grid opacity-50" />
    <div className={`relative mx-auto ${wide === "full" ? "max-w-[1440px]" : wide ? "max-w-[1280px]" : "max-w-[1100px]"} px-4 pb-12 pt-4 sm:px-6`}>
      <div className={`${eyebrow ? "mb-6" : "mb-4"} flex flex-wrap items-end justify-between gap-4`}>
        <div>
          {eyebrow ? <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent-text)]/60">{`// ${eyebrow}`}</div> : null}
          <h1 className="text-2xl font-medium tracking-[-0.01em] text-[var(--text)]" style={display}>{title}</h1>
          {subtitle ? <p className="mt-2 max-w-2xl text-[13px] text-[var(--text-secondary)]">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
      <BetaFootnote />
    </div>
  </div>
);

/** G2 of docs/lean-beta/in-app-copy.md, on every Lean page */
export const BetaFootnote: FC = () => (
  <p data-testid="lean-beta-footnote" className="mt-8 text-[11px] text-[var(--text-dim)]">
    Test network, no real money. Beta, not audited: you can lose everything you put in.{" "}
    <Link href="/earn/risk" className="underline hover:text-[var(--text-secondary)]">Risks</Link>
  </p>
);

export const Panel: FC<{ title?: ReactNode; right?: ReactNode; children: ReactNode; testid?: string; className?: string; pad?: boolean }> = ({ title, right, children, testid, className = "", pad = true }) => (
  <section data-testid={testid} className={`rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] ${pad ? "p-4" : ""} ${className}`}>
    {title || right ? (
      <div className={`flex items-center justify-between gap-2 ${pad ? "mb-3" : "px-4 pt-4 pb-3"}`}>
        {title ? <h2 className="text-[11px] font-semibold uppercase tracking-[0.15em] text-[var(--text-secondary)]">{title}</h2> : <span />}
        {right}
      </div>
    ) : null}
    {children}
  </section>
);

export const Stat: FC<{ label: ReactNode; value: ReactNode; testid?: string; tone?: "long" | "short" | "warn" | null; hint?: string }> = ({ label, value, testid, tone, hint }) => (
  <div title={hint}>
    <dt className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-dim)]">{label}</dt>
    <dd data-testid={testid} className="mt-1 text-[15px] tabular-nums" style={{ ...mono, color: tone === "long" ? "var(--long)" : tone === "short" ? "var(--short)" : tone === "warn" ? "var(--warning)" : "var(--text)" }}>{value}</dd>
  </div>
);

export const StatGrid: FC<{ children: ReactNode; cols?: 2 | 3 | 4 | 5 | 6 }> = ({ children, cols = 4 }) => (
  <dl className={`grid grid-cols-2 gap-4 ${cols === 3 ? "md:grid-cols-3" : cols === 5 ? "md:grid-cols-5" : cols === 6 ? "md:grid-cols-6" : cols === 2 ? "md:grid-cols-2" : "md:grid-cols-4"}`}>{children}</dl>
);

/** one line under an action: what is happening now, what landed, or a plain-words refusal */
export const ActionStatus: FC<{ status: string | null; error: string | null; /** the transaction behind `status` */ tx?: string | null; testid?: string }> = ({ status, error, tx, testid = "lean-action-status" }) =>
  error || status ? (
    <div data-testid={testid} data-kind={error ? "error" : "ok"} role="status" className="rounded-sm border px-3 py-2 text-[12px]"
      style={{ borderColor: error ? "color-mix(in srgb, var(--short) 40%, transparent)" : "var(--border)", color: error ? "var(--short)" : "var(--text-secondary)" }}>
      {error ?? status}{!error && tx ? <> · <a className="underline" href={explorerTx(tx)} target="_blank" rel="noreferrer">View</a></> : null}
    </div>
  ) : null;

export const Notice: FC<{ children: ReactNode; tone?: "info" | "warn" | "error"; testid?: string }> = ({ children, tone = "info", testid }) => (
  <div data-testid={testid} data-obs={tone === "info" ? undefined : tone} role={tone === "error" ? "alert" : "note"} className="rounded-sm border px-4 py-3 text-[13px]"
    style={{ borderColor: tone === "warn" ? "color-mix(in srgb, var(--warning) 40%, transparent)" : tone === "error" ? "color-mix(in srgb, var(--short) 40%, transparent)" : "var(--border)", color: tone === "warn" ? "var(--warning)" : tone === "error" ? "var(--short)" : "var(--text-secondary)" }}>
    {children}
  </div>
);

export const Empty: FC<{ title: string; children?: ReactNode; testid?: string }> = ({ title, children, testid }) => (
  <div data-testid={testid} className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] px-6 py-12 text-center">
    <h3 className="text-xl font-medium tracking-tight text-[var(--text)]" style={display}>{title}</h3>
    {children ? <div className="mt-2 text-[13px] text-[var(--text-secondary)]">{children}</div> : null}
  </div>
);

export const ConnectPrompt: FC<{ what: string; testid?: string }> = ({ what, testid = "lean-connect-prompt" }) => (
  <div data-testid={testid} className="flex flex-col items-center gap-3 rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] px-6 py-10 text-center">
    <p className="text-[13px] text-[var(--text-secondary)]">Connect a wallet to {what}.</p>
    <ConnectButton />
  </div>
);

export const inputCls = "min-h-[40px] w-full rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[13px] tabular-nums text-[var(--text)] placeholder-[var(--text-dim)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]";
export const thCls = "px-3 py-2 text-left text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-dim)]";
export const tdCls = "px-3 py-2.5 text-[13px] tabular-nums";

/** USDC atoms (6 dp) as $1,234.56 */
export function usd(v: bigint | null | undefined, dp = 2, dec = 6): string {
  if (v == null) return "–";
  const neg = v < 0n;
  const s = formatUnits(neg ? -v : v, dec, dp);
  const [i, f] = s.split(".");
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = dp > 0 ? (f ?? "").padEnd(Math.min(dp, 2), "0") : "";
  return `${neg ? "-" : ""}$${grouped}${frac ? `.${frac}` : ""}`;
}
/** a price in quote atoms per base unit (6 dp) */
/** a market price: as many digits as it takes to tell two of them apart (a token can cost $0.000004) */
export const price = (v: bigint | null | undefined): string => formatMarkPrice(v == null ? null : Number(v) / 1e6, "–");
/** base-asset quantity in POS_SCALE (6 dp) */
export const qty = (v: bigint | null | undefined, dp = 4): string => (v == null ? "–" : formatUnits(v < 0n ? -v : v, 6, dp));
export const shortKey = (k: string | { toBase58(): string }, n = 4): string => { const s = typeof k === "string" ? k : k.toBase58(); return `${s.slice(0, n)}…${s.slice(-n)}`; };
export const explorerTx = (sig: string): string => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAddr = (a: string): string => `https://explorer.solana.com/address/${a}?cluster=devnet`;
export function ago(iso: string | undefined | null): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}

/** the first read of a page normally takes about a second; on a busy RPC its own retries run for half a minute before there is an error to show */
const SLOW_AFTER_MS = 2_000;
export const LoadingBox: FC<{ what?: string }> = ({ what = "Loading…" }) => {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS); return () => clearTimeout(t); }, []);
  return (
    <>
      {slow && <Notice testid="lean-loading-slow">The network is busy. Still trying.</Notice>}
      <div data-testid="lean-loading" role="status" className={`${slow ? "mt-3 " : ""}grid h-40 place-items-center rounded-sm border border-[var(--border)] bg-[var(--panel-bg)] text-[13px] text-[var(--text-secondary)]`}><span className="animate-pulse motion-reduce:animate-none">{what}</span></div>
    </>
  );
};

/** the one sentence for reads that have failed and are being tried again: nothing the person did, and nothing for them to do */
export const RETRYING_TEXT = "Still loading. Trying again every few seconds.";
/** a fault that trying again does not mend (a wrong build or deployment): said as it is, in red */
const LASTING = /refusing|not enabled|no deployment is configured|only support a quote token/i;

/** what a page says when its reads fail and there is nothing to show yet: calm, unless it is a fault that stays */
export const Retrying: FC<{ error: string; testid: string }> = ({ error, testid }) =>
  LASTING.test(error) && !/did not answer/i.test(error) ? <Notice tone="error" testid={testid}>{error}</Notice> : <Notice testid={testid}>{RETRYING_TEXT}</Notice>;

/** how long ago, for the line above a list that is not live: "40 s", "5 min", "3 h" */
export const spanWords = (ms: number): string => { const s = Math.max(1, Math.round(ms / 1000)); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`; };

/** over a list that is the last known one and not the live one: how old it is. Nothing while it is recent and no read has failed (the page is only loading) */
export const LookNote: FC<{ m: { isEarly?: boolean; earlyAt?: number | undefined; failing?: boolean | undefined } }> = ({ m }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(t); }, []);
  if (!m.isEarly || m.earlyAt === undefined) return null;
  const age = now - m.earlyAt;
  if (!m.failing && age < MAX_TOTAL_AGE_MS) return null;
  // no role="status": the age changes every second and a screen reader would read it out every second
  return <div data-testid="lean-updating" className="rounded-sm border border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">Updating. Prices from {spanWords(age)} ago.</div>;
};

/** shown by every Lean page while the deployment manifest loads or when it fails */
/** `loading`: the page's own skeleton. It stays under the line too: the page is being tried again, not gone */
export const DeploymentGate: FC<{ error: string | null; ready: boolean; loading?: ReactNode; children: ReactNode }> = ({ error, ready, loading = <LoadingBox />, children }) =>
  error ? <><Retrying error={error} testid="lean-unavailable" />{loading}</> : !ready ? <>{loading}</> : <>{children}</>;
