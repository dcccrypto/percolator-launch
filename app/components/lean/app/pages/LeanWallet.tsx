"use client";

/** The wallet, as a part of the portfolio (/wallet leads there): devnet SOL, test USDC, the faucet and the addresses, in one block */
import useSWR from "swr";
import type { FC } from "react";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";
import { AddressLine, Button, Card, StatTile, moneyText } from "../../kit";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";

/** `beside`: the sum over it says the wallet's USDC and the money in trades already */
export const WalletBlock: FC<{ beside?: boolean; inTrades?: bigint | null }> = ({ beside, inTrades }) => {
  const app = useLeanApp(), a = useLeanAccount(), faucet = useLeanAppFaucet();
  const w = a.wallet?.toBase58() ?? null;
  const sol = useSWR(w ? ["lean-wallet-sol", w] : null, () => app.connection.getBalance(a.wallet!, "confirmed"), { refreshInterval: 30_000, dedupingInterval: 10_000, revalidateOnFocus: false });
  const solText = sol.data === undefined ? (sol.error ? null : undefined) : `${(sol.data / 1e9).toLocaleString(undefined, { maximumFractionDigits: 4 })} SOL`;
  const mint = app.info?.quoteMint?.toBase58() ?? null;
  if (!w) return null;
  return (
    <Card testid="lean-wallet-balances" id="wallet" title="Wallet">
      <div className="flex flex-wrap items-end gap-x-10 gap-y-3 px-3 pb-3">
        {beside ? null : <StatTile size="lg" label="Test USDC" testid="lean-wallet-usdc" value={a.tokenBalance == null ? (a.error ? null : undefined) : moneyText(a.tokenBalance)} help="What you trade with. It has no real value." />}
        <StatTile size="sm" label="Devnet SOL" testid="lean-wallet-sol" value={solText} help="Pays the network fee of every transaction." sub={sol.error && sol.data === undefined ? <span data-testid="lean-wallet-sol-error" className="text-warn">Could not be read. Trying again.</span> : null} />
        {beside ? null : <StatTile size="sm" label="In trades" testid="lean-wallet-in-markets" value={inTrades == null ? inTrades : moneyText(inTrades)} />}
        {faucet.enabled ? (
          <div data-testid="lean-wallet-faucet" className="flex flex-wrap items-center gap-3">
            <Button data-testid="lean-wallet-faucet-claim" busy={faucet.busy} onClick={() => void faucet.claim().then(() => Promise.all([a.refresh(), sol.mutate()]))}>Get test USDC and SOL</Button>
            {faucet.msg && <span data-testid="lean-wallet-faucet-msg" role="status">{faucet.msg}</span>}
          </div>
        ) : null}
      </div>
      <div data-testid="lean-wallet-addresses" className="flex flex-wrap gap-x-8 gap-y-3 border-t border-line px-3 py-2">
        <AddressLine address={w} label="Your wallet" testid="lean-wallet-address-copy" />
        {mint ? <AddressLine address={mint} label="Test USDC mint" testid="lean-wallet-mint-copy" /> : null}
      </div>
    </Card>
  );
};

export default function LeanWallet() {
  return <WalletBlock inTrades={usePortfolio().inTrades} />;
}
