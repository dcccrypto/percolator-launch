"use client";

/** /wallet on the Lean engine: devnet SOL, test USDC, trading-account collateral, faucet, addresses */
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { useState, type FC } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/Button";
import { useLeanAccount, useLeanApp, useLeanAppFaucet, useLeanMarkets } from "../LeanAppProvider";
import { walletUnread } from "../shared";
import { ConnectPrompt, DeploymentGate, Notice, PageShell, Panel, Stat, StatGrid, explorerAddr, mono, usd } from "../ui";

const CopyRow: FC<{ label: string; value: string; testid: string }> = ({ label, value, testid }) => {
  const [done, setDone] = useState(false);
  return (
    <div className="flex flex-col gap-1 border-t border-[var(--border)] pt-3 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-dim)]">{label}</div>
        <a data-testid={`${testid}-value`} className="block break-all text-[12px] text-[var(--text)] hover:text-[var(--accent-text)]" style={mono} href={explorerAddr(value)} target="_blank" rel="noreferrer">{value}</a>
      </div>
      <Button size="sm" variant="secondary" data-testid={`${testid}-copy`} onClick={() => { void navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done ? "Copied" : "Copy"}</Button>
    </div>
  );
};

export default function LeanWallet() {
  const app = useLeanApp();
  const a = useLeanAccount(), items = useLeanMarkets().items;
  const faucet = useLeanAppFaucet();
  const w = a.wallet?.toBase58() ?? null;
  const sol = useSWR(w ? ["lean-wallet-sol", w] : null, () => app.connection.getBalance(a.wallet!, "confirmed"), { refreshInterval: 30_000, dedupingInterval: 10_000, revalidateOnFocus: false, keepPreviousData: true });
  const solText = sol.data === undefined ? (sol.error ? "–" : "…") : `${(sol.data / 1e9).toLocaleString(undefined, { maximumFractionDigits: 4 })} SOL`;
  const mint = app.info?.quoteMint.toBase58() ?? null;
  return (
    <PageShell testid="lean-wallet-page" eyebrow="WALLET" title="Wallet" subtitle="Balances on Solana devnet. Nothing here is real money.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!w ? <ConnectPrompt what="see your balances" testid="lean-wallet-connect" /> : (
          <>
            <Panel title="Balances" testid="lean-wallet-balances">
              <StatGrid cols={3}>
                <Stat label="SOL (devnet)" testid="lean-wallet-sol" value={solText} hint="SOL pays network fees" />
                <Stat label="Test USDC in wallet" testid="lean-wallet-usdc" value={a.tokenBalance == null ? "…" : usd(a.tokenBalance)} />
                {app.adapter?.seatsOnly
                  ? <Stat label="In markets" testid="lean-wallet-in-markets" value={!items ? "…" : walletUnread(items, w) ? "–" : usd(items.reduce((s, x) => s + (x.seat ? seatWorth(x.seat.account) : 0n), 0n))} hint="Each market holds its own money" />
                  : <Stat label="Trading-account collateral" testid="lean-wallet-collateral" value={a.account === undefined ? "…" : a.account ? usd(a.account.capital) : "no account yet"} />}
              </StatGrid>
              <p data-testid="lean-wallet-sol-note" className="mt-3 text-[11px] text-[var(--text-dim)]">SOL pays network fees for every transaction. Test USDC is what you trade with; {app.adapter?.seatsOnly ? "you deposit it on the page of the market you trade." : "move it into your trading account from Portfolio."}</p>
              {sol.error && sol.data === undefined ? <div className="mt-3"><Notice tone="warn" testid="lean-wallet-sol-error">The SOL balance could not be read right now. It retries on its own.</Notice></div> : null}
            </Panel>
            {faucet.enabled ? (
              <Panel title="Devnet test funds" testid="lean-wallet-faucet">
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm" variant="glow" data-testid="lean-wallet-faucet-claim" loading={faucet.busy} disabled={faucet.busy} onClick={() => void faucet.claim().then(() => Promise.all([a.refresh(), sol.mutate()]))}>Get test USDC and SOL</Button>
                  {faucet.msg && <span data-testid="lean-wallet-faucet-msg" className="text-[12px] text-[var(--text-secondary)]">{faucet.msg}</span>}
                </div>
              </Panel>
            ) : null}
            <Panel title="Addresses" testid="lean-wallet-addresses">
              <div className="flex flex-col gap-3">
                <CopyRow label="Your wallet" value={w} testid="lean-wallet-address" />
                {mint ? <CopyRow label="Test USDC mint" value={mint} testid="lean-wallet-mint" /> : null}
              </div>
            </Panel>
          </>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
