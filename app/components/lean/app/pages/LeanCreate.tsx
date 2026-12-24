"use client";

/** /create on the Lean engine: the launch panel (create + open in 2 approvals), with the wallet's USDC, the faucet and any market it has not opened yet. */
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { reviewFor, STATE_TEXT } from "@/lib/engine/addons/review-status";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { CreateMarketPanel, type UnfinishedMarket } from "../../addons/CreateMarketPanel";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import { isCreator, useOrderedMarkets } from "../shared";
import { DeploymentGate, Notice, PageShell } from "../ui";

export default function LeanCreate() {
  const app = useLeanApp();
  const wallet = useWalletCompat().publicKey ?? null;
  const m = useOrderedMarkets();
  const a = useLeanAccount();
  const faucet = useLeanAppFaucet();
  const review = reviewFor("launcher");
  const { ctx, caps } = app.addons;
  // only a market that was never opened: one whose creator took the liquidity out is on My markets
  const unfinished: UnfinishedMarket[] = m.ordered.flatMap((it) => (it.record && it.trading && it.trading.stage === "no-risk" && marketGroup(it) !== "ended" && isCreator(it, wallet) ? [{ market: it.address, record: it.record, name: m.nameOf(it) }] : []));
  return (
    <PageShell testid="lean-create-page" eyebrow="LAUNCH" title={<><span className="font-normal">Launch a </span>Market</>} subtitle="Pick a token, set the dials, launch. Open for trading in about a minute.">
      <DeploymentGate error={app.error} ready={!!app.adapter && app.addons.loaded}>
        {!ctx || !caps?.createMarket ? <Notice tone="warn" testid="lean-create-unavailable">Market creation is not available right now.</Notice> : (
          <div data-testid="lean-create-panel">
            <CreateMarketPanel ctx={ctx} usdc={wallet ? a.tokenBalance : undefined} unfinished={unfinished} onOpened={() => { void m.refresh(); void a.refresh(); }}
              faucet={faucet.enabled ? <span className="flex items-center gap-2"><Button size="sm" variant="glow" data-testid="lean-faucet" loading={faucet.busy} disabled={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</Button>{faucet.msg && <span data-testid="lean-faucet-msg">{faucet.msg}</span>}</span> : undefined} />
            {review ? <details data-testid="lean-create-review" data-state={review.state} className="mt-4 text-[12px] text-[var(--text-secondary)]"><summary className="cursor-pointer">Launcher: {STATE_TEXT[review.state]}. Test network only.</summary><p className="mt-2 max-w-[75ch]">{review.note}</p></details> : null}
          </div>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
