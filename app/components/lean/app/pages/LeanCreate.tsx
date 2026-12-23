"use client";

/** /create on the Lean engine: the launcher panel (2 approvals, resumable) wrapped with a plain-words "What happens" column. */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CreateMarketPanel } from "../../addons/CreateMarketPanel";
import { reviewFor } from "@/lib/engine/addons/review-status";
import { LP_DEPOSIT_PAUSED } from "@/lib/engine/addons/views/enable";
import { useLeanApp } from "../LeanAppProvider";
import { DeploymentGate, Notice, Panel, PageShell } from "../ui";

const stateText = { "not-passed": "security review not passed", "passed-with-notes": "reviewed, fixes pending recheck", "beta-accepted": "reviewed, not a plain pass, accepted for the beta", passed: "security review passed", "no-custom-program": "no program of ours" } as const;

/** the panel does not export the launched address; it prints it in [data-testid=launcher-done]. Read it from there (display only). */
function useLaunchedMarket(root: React.RefObject<HTMLElement | null>): string | null {
  const [addr, setAddr] = useState<string | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const scan = () => {
      const t = el.querySelector('[data-testid="launcher-done"]')?.textContent ?? "";
      setAddr(t.match(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/)?.[0] ?? null);
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [root]);
  return addr;
}

export default function LeanCreate() {
  const app = useLeanApp();
  const ref = useRef<HTMLDivElement>(null);
  const launched = useLaunchedMarket(ref);
  const { ctx, caps } = app.addons;
  const review = reviewFor("launcher");
  const available = !!ctx && !!caps?.createMarket;

  return (
    <PageShell testid="lean-create-page" eyebrow="LAUNCH" title={<><span className="font-normal">Launch a </span>Market</>}
      subtitle={LP_DEPOSIT_PAUSED ? "Create a perpetual market on any Solana token with enough trading, and set its rules. Opening it for trading (first liquidity) is paused for now." : "Create a perpetual market on any Solana token with enough trading, set its rules, then put in the first liquidity to open it for trading."}>
      <DeploymentGate error={app.error} ready={!!app.adapter && app.addons.loaded}>
        {!available ? (
          <Notice tone="warn" testid="lean-create-unavailable">Market creation is not available on this deployment.</Notice>
        ) : (
          <div data-testid="lean-create-grid" className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              {review ? <p data-testid="lean-create-review" data-state={review.state} className="text-[12px] text-[var(--text-dim)]">Test network only · {stateText[review.state]} ({review.note})</p> : null}
              <div ref={ref} data-testid="lean-create-panel"><CreateMarketPanel ctx={ctx!} /></div>
              {launched ? (
                <Notice testid="lean-create-next">
                  Your market exists but nobody can trade it yet.{" "}
                  {LP_DEPOSIT_PAUSED ? <>Enabling trading is paused for now (see <Link data-testid="lean-create-enable-link" className="font-medium text-[var(--accent)] underline" href={`/trade/${launched}`}>the market page</Link>). Find it any time under{" "}</> : <><Link data-testid="lean-create-enable-link" className="font-medium text-[var(--accent)] underline" href={`/trade/${launched}`}>Enable trading</Link>
                  {" "}(3 wallet approvals), or find it any time under{" "}</>}
                  <Link data-testid="lean-create-mymarkets-link" className="underline" href="/my-markets">My markets</Link>.
                </Notice>
              ) : null}
            </div>
            <div className="flex flex-col gap-4">
              <Panel title="What happens" testid="lean-create-what">
                <ol className="list-decimal space-y-3 pl-5 text-[13px] text-[var(--text-secondary)]">
                  <li><span className="text-[var(--text)]">Launch.</span> Two wallet approvals, about 0.006 SOL in network costs. If one fails, press Finish launch: it continues where it stopped.</li>
                  {LP_DEPOSIT_PAUSED ? (
                    <li data-testid="lean-create-enable-paused"><span className="text-[var(--text)]">Enable trading.</span> Paused for now: it adds liquidity, and this app cannot take liquidity back out yet. Until it is on, nobody can open a position on a new market.</li>
                  ) : (
                                    <li><span className="text-[var(--text)]">Enable trading.</span> From <Link className="underline" href="/my-markets">My markets</Link> or the market page. Until you do, nobody can open a position. Three approvals: the risk controller, its settlement accounts, then your liquidity. Put in at least what the form asks; the <Link className="underline" href="/faucet">faucet</Link> gives 2,500 test USDC. You can take your liquidity back from My markets, but while anyone holds an open position on the market all of it is held back (no time limit); the form says what always stays behind.</li>
                  )}
                </ol>
              </Panel>
              <Panel title="Fees" testid="lean-create-fees">
                <p className="text-[13px] text-[var(--text-secondary)]">The exact split is shown on the form before you sign. Fees go to a launcher account first. Anyone can trigger the split; your share is paid to your wallet.</p>
              </Panel>
              <Panel title="Fixed and not yours" testid="lean-create-fixed">
                <ul className="list-disc space-y-2 pl-5 text-[13px] text-[var(--text-secondary)]">
                  <li>Margins, fees, speed limit and fee recipient cannot be changed after launch.</li>
                  <li>You cannot pause or halt this market. Only the protocol can halt its price.</li>
                  <li>A price counts only if its feed updated less than 60 seconds ago. If your price goes stale, anyone can wind your market down.</li>
                </ul>
              </Panel>
              <Panel title="Which assets" testid="lean-create-assets">
                <p className="text-[13px] text-[var(--text-secondary)]">BTC, SOL and ETH use Pyth. For any other Solana token, search it in the form: its price feed is set up for you, free, in about a minute. The token needs at least $25,000 in its pools and a pool at least 24 hours old. Its price can move at most about 10% a minute, so a short spike moves the market less than the pool.</p>
              </Panel>
              <p className="text-[11px] text-[var(--text-dim)]">Your liquidity is the market&apos;s money: it backs every trade and it can lose. <Link href="/earn/risk" className="underline">Risk disclosures</Link></p>
            </div>
          </div>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
