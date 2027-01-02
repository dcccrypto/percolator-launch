"use client";

/** /faucet and /devnet-mint on the Lean engine: devnet test USDC plus a top-up of devnet SOL for fees. */
import Link from "next/link";
import { useState, type FC } from "react";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { AddressLine, Button, ButtonLink, Card, Empty, Help, Notice, Page, StatTile } from "../../kit";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import { DeploymentGate, usd } from "../ui";

const Onward: FC = () => (
  <div className="flex flex-col gap-2 sm:flex-row">
    <ButtonLink href="/trade" kind="act" size="l" data-testid="lean-faucet-trade-link">Trade</ButtonLink>
    <ButtonLink href="/create" size="l">Launch a market</ButtonLink>
  </div>
);

export default function LeanFaucet() {
  const app = useLeanApp();
  const a = useLeanAccount();
  const f = useLeanAppFaucet();
  const [claimed, setClaimed] = useState(false);
  const mint = app.info?.quoteMint.toBase58() ?? null;
  const done = claimed && !!f.msg && !f.busy && /sent/i.test(f.msg);
  const refused = !!f.msg && !f.busy && !/sent/i.test(f.msg);
  const funded = a.tokenBalance != null && a.tokenBalance > 0n;
  // a reason from the server that does not say what to do next gets the next step here
  const next = !refused || funded || /try|claim again/i.test(f.msg ?? "") ? null : "Try again in a little while.";
  return (
    <Page testid="lean-faucet-page" title="Test money" width="text">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!a.wallet ? (
          <Card>
            <Empty testid="lean-faucet-connect" mascot title="Connect a wallet to get free test USDC and SOL for fees." action={<div className="grid justify-items-center gap-1"><ConnectButton /><Link href="/try" className="inline-block py-2 text-act hover:underline">How to try it</Link></div>} />
          </Card>
        ) : (
          <Card testid="lean-faucet-info" pad>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <StatTile size="lg" label="You have" testid="lean-faucet-balance" value={a.tokenBalance == null ? (a.error ? null : undefined) : usd(a.tokenBalance)} sub={mint ? <AddressLine address={mint} label="test USDC" testid="lean-faucet-mint" /> : null} />
                <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
                  {f.enabled ? <Button kind={done ? "plain" : "act"} size="l" data-testid="lean-faucet-claim-btn" busy={f.busy} busyText="Sending" onClick={() => void f.claim().then(() => { setClaimed(true); void a.refresh(); })}>Get free test money</Button>
                    : f.checked ? null : <Button size="l" role="status" data-testid="lean-faucet-checking" why="Checking the faucet…">Get free test money</Button>}
                  <span data-testid="lean-faucet-limits" className="inline-flex">
                    <Help label="why it can say no" align="right">A wallet that still holds half a grant can&rsquo;t claim again: spend some first. It can also refuse a wallet that already claimed today (the day turns at 00:00 UTC). There is a daily limit per network address and an hourly one for everybody. SOL comes only when your wallet is low on it.</Help>
                  </span>
                </div>
              </div>
              {f.msg ? <p data-testid="lean-faucet-msg" role="status" className="border-t border-line pt-3 text-ink first-letter:uppercase">{f.msg}</p> : null}
              {next ? <p className="text-soft">{next}</p> : null}
              {refused ? <p data-testid="lean-faucet-elsewhere" className="text-soft">{/busy/i.test(f.msg ?? "") ? "This faucet's limit is for each hour. " : ""}Devnet SOL for fees is also at <a className="-my-2 inline-block py-2 text-act underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>.</p> : null}
              {done || (refused && funded) ? <div data-testid="lean-faucet-next"><Onward /></div> : null}
            </div>
          </Card>
        )}
        {a.wallet && !f.enabled && f.checked ? (
          <Notice tone="warn" testid="lean-faucet-off">The faucet is off right now: check back later. Devnet SOL: <a className="text-act underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a></Notice>
        ) : null}
      </DeploymentGate>
    </Page>
  );
}
