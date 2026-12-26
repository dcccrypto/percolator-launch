"use client";

/** /faucet and /devnet-mint on the Lean engine: devnet test USDC plus a top-up of devnet SOL for fees. */
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import { ConnectPrompt, DeploymentGate, Notice, PageShell, Panel, Stat, StatGrid, explorerAddr, mono, shortKey, usd } from "../ui";

export default function LeanFaucet() {
  const app = useLeanApp();
  const a = useLeanAccount();
  const f = useLeanAppFaucet();
  const [claimed, setClaimed] = useState(false);
  const mint = app.info?.quoteMint.toBase58() ?? null;
  const done = claimed && !!f.msg && !f.busy && /sent/i.test(f.msg);
  return (
    <PageShell testid="lean-faucet-page" eyebrow="DEVNET" title="Test funds" subtitle="Free test USDC to trade with, and a little devnet SOL for fees.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        <Panel title="Your wallet" testid="lean-faucet-info">
          <StatGrid cols={2}>
            <div><Stat label="Quote token (test USDC mint)" testid="lean-faucet-mint" value={mint ? <a className="hover:text-[var(--accent-text)]" href={explorerAddr(mint)} target="_blank" rel="noreferrer" style={mono}>{shortKey(mint, 6)}</a> : "–"} /></div>
            <div><Stat label="Your wallet USDC" testid="lean-faucet-balance" value={!a.wallet ? "–" : a.tokenBalance == null ? "…" : usd(a.tokenBalance)} /></div>
          </StatGrid>
        </Panel>
        {!a.wallet ? <ConnectPrompt what="claim test funds" testid="lean-faucet-connect" /> : f.enabled ? (
          <Panel title="Claim" testid="lean-faucet-claim">
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="glow" size="md" data-testid="lean-faucet-claim-btn" loading={f.busy} disabled={f.busy}
                onClick={() => void f.claim().then(() => { setClaimed(true); void a.refresh(); })}>Get test USDC and SOL</Button>
              {f.msg && <span data-testid="lean-faucet-msg" role="status" className="text-[13px] text-[var(--text-secondary)]">{f.msg}</span>}
            </div>
            {done && <p className="mt-3 text-[13px]" data-testid="lean-faucet-next">Funds are on the way. <Link className="underline" href="/trade" data-testid="lean-faucet-trade-link">Go to trade</Link></p>}
          </Panel>
        ) : !f.checked ? (
          <p role="status" data-testid="lean-faucet-checking" className="text-[13px] text-[var(--text-secondary)]">Checking the faucet…</p>
        ) : (
          <Notice tone="warn" testid="lean-faucet-off">
            The test-funds faucet is off on this deployment right now. You can get devnet SOL for fees from{" "}
            <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>. Test USDC comes from this faucet only, so check back later.
          </Notice>
        )}
        <details data-testid="lean-faucet-limits" className="text-[12px] text-[var(--text-dim)]">
          <summary className="cursor-pointer">Limits</summary>
          <p className="mt-2 max-w-[75ch]">A wallet that already holds half a grant or more can&rsquo;t claim again: spend some first. There is a daily limit per network address and an hourly limit for everybody, so it can say &ldquo;busy&rdquo;: try again later. SOL is sent only when your wallet is low on it. More devnet SOL: <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>.</p>
        </details>
      </DeploymentGate>
    </PageShell>
  );
}
