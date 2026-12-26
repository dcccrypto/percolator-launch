"use client";

/** /wallet on the Lean engine: devnet SOL, test USDC, the money in markets, the faucet and the addresses, in one block */
import useSWR from "swr";
import { SeatsPanel } from "../../addons/SeatsPanel";
import { AddressLine, BusyButton, Card, StatTile, ring } from "../kit";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import Link from "next/link";
import { ConnectPrompt, DeploymentGate, PageShell, usd } from "../ui";

export default function LeanWallet() {
  const app = useLeanApp(), a = useLeanAccount(), faucet = useLeanAppFaucet();
  const w = a.wallet?.toBase58() ?? null;
  const sol = useSWR(w ? ["lean-wallet-sol", w] : null, () => app.connection.getBalance(a.wallet!, "confirmed"), { refreshInterval: 30_000, dedupingInterval: 10_000, revalidateOnFocus: false, keepPreviousData: true });
  const solText = sol.data === undefined ? (sol.error ? null : undefined) : `${(sol.data / 1e9).toLocaleString(undefined, { maximumFractionDigits: 4 })} SOL`;
  const mint = app.info?.quoteMint.toBase58() ?? null;
  return (
    <PageShell testid="lean-wallet-page" title="Wallet" actions={w ? <Link href="/portfolio" className={`inline-flex min-h-10 items-center rounded-sm text-[13px] text-[var(--accent-text)] underline underline-offset-2 ${ring}`}>Portfolio</Link> : null}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!w ? <ConnectPrompt what="see your balances" testid="lean-wallet-connect" /> : (
          <Card testid="lean-wallet-balances">
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 p-4 sm:grid-cols-3 sm:p-6">
              <StatTile className="max-sm:col-span-2" size="lg" label="Test USDC" testid="lean-wallet-usdc" value={a.tokenBalance == null ? (a.error ? null : undefined) : usd(a.tokenBalance)} help="What you trade with. It has no real value." />
              <StatTile label="Devnet SOL" testid="lean-wallet-sol" value={solText} help="Pays the network fee of every transaction." sub={sol.error && sol.data === undefined ? <span data-testid="lean-wallet-sol-error" className="text-[var(--warning)]">Could not be read. Trying again.</span> : null} />
              {app.adapter?.seatsOnly ? <SeatsPanel testid="lean-wallet-in-markets" />
                : <StatTile label="In your trading account" testid="lean-wallet-collateral" value={a.account === undefined ? undefined : a.account ? usd(a.account.capital) : usd(0n)} />}
            </div>
            {faucet.enabled ? (
              <div data-testid="lean-wallet-faucet" className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] px-4 py-3 sm:px-6">
                <BusyButton size="sm" variant="primary" data-testid="lean-wallet-faucet-claim" busy={faucet.busy} onClick={() => void faucet.claim().then(() => Promise.all([a.refresh(), sol.mutate()]))}>Get test USDC and SOL</BusyButton>
                {faucet.msg && <span data-testid="lean-wallet-faucet-msg" role="status" className="text-[13px] text-[var(--text)]">{faucet.msg}</span>}
              </div>
            ) : null}
            <div data-testid="lean-wallet-addresses" className="flex flex-wrap gap-x-8 gap-y-3 border-t border-[var(--border)] px-4 py-3 sm:px-6">
              <AddressLine address={w} label="Your wallet" testid="lean-wallet-address-copy" />
              {mint ? <AddressLine address={mint} label="Test USDC mint" testid="lean-wallet-mint-copy" /> : null}
            </div>
          </Card>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
