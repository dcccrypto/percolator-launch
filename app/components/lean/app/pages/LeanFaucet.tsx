"use client";

/** /faucet and /devnet-mint on the Lean engine: devnet test USDC plus a top-up of devnet SOL for fees. */
import Link from "next/link";
import { useState } from "react";
import { AddressLine, BusyButton, Card, StatTile, ring } from "../kit";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import { ConnectPrompt, DeploymentGate, Notice, PageShell, usd } from "../ui";

export default function LeanFaucet() {
  const app = useLeanApp();
  const a = useLeanAccount();
  const f = useLeanAppFaucet();
  const [claimed, setClaimed] = useState(false);
  const mint = app.info?.quoteMint.toBase58() ?? null;
  const done = claimed && !!f.msg && !f.busy && /sent/i.test(f.msg);
  return (
    <PageShell testid="lean-faucet-page" title="Test funds" subtitle="Free test USDC to trade with, and a little devnet SOL for fees.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!a.wallet ? <ConnectPrompt what="claim test funds" testid="lean-faucet-connect" /> : (
          <Card testid="lean-faucet-info">
            <div className="flex flex-wrap items-end justify-between gap-4 p-4 sm:p-6">
              <StatTile size="lg" label="You have" testid="lean-faucet-balance" value={a.tokenBalance == null ? (a.error ? null : undefined) : usd(a.tokenBalance)} sub={mint ? <AddressLine address={mint} label="test USDC" testid="lean-faucet-mint" /> : null} />
              {f.enabled ? <BusyButton variant="primary" size="md" data-testid="lean-faucet-claim-btn" busy={f.busy} onClick={() => void f.claim().then(() => { setClaimed(true); void a.refresh(); })}>Get test USDC and SOL</BusyButton>
                : f.checked ? null : <p role="status" data-testid="lean-faucet-checking" className="text-[13px] text-[var(--text-secondary)]">Checking the faucet…</p>}
            </div>
            {f.msg || done ? (
              <p className="border-t border-[var(--border)] px-4 py-3 text-[13px] sm:px-6">{f.msg && <span data-testid="lean-faucet-msg" role="status">{f.msg}</span>}{done && <span data-testid="lean-faucet-next"> <Link className="text-[var(--accent-text)] underline underline-offset-2" href="/trade" data-testid="lean-faucet-trade-link">Go to trade</Link></span>}</p>
            ) : null}
          </Card>
        )}
        {a.wallet && !f.enabled && f.checked ? (
          <Notice tone="warn" testid="lean-faucet-off">The faucet is off right now, and test USDC comes from nowhere else: check back later. Devnet SOL: <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a></Notice>
        ) : null}
        <details data-testid="lean-faucet-limits" className="text-[12px] text-[var(--text-secondary)]">
          <summary className={`inline-flex min-h-10 cursor-pointer items-center rounded-sm ${ring}`}>Why can it say no?</summary>
          <p className="max-w-[75ch]">A wallet that still holds half a grant can&rsquo;t claim again: spend some first. There is a daily limit per network address and an hourly one for everybody. SOL comes only when your wallet is low on it.</p>
        </details>
      </DeploymentGate>
    </PageShell>
  );
}
