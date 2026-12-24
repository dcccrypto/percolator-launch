"use client";

/** /create on the Lean engine: the launch panel (2 approvals, resumable). */
import { useState } from "react";
import { reviewFor, STATE_TEXT } from "@/lib/engine/addons/review-status";
import { CreateMarketPanel, type Opening } from "../../addons/CreateMarketPanel";
import { EnableTradingBox } from "../../addons/MarketLimitsPanel";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { DeploymentGate, Notice, PageShell } from "../ui";

export default function LeanCreate() {
  const app = useLeanApp();
  const review = reviewFor("launcher");
  const { ctx, caps } = app.addons;
  const m = useLeanMarkets(), accountBusy = useLeanAccount().actions.busy !== null, w = useWalletCompat();
  // whose press the shared status and error lines are about: an older action's error is not this market's
  const [pressed, setPressed] = useState<string | null>(null);
  // the opening step of the market just created, on the same screen: the same box and the same two approvals as on its market page
  const opening = (market: string): Opening => {
    const it = m.items?.find((x) => x.address.toBase58() === market), key = `${market}:${w.publicKey?.toBase58()}`, mine = pressed === key;
    if (it?.trading?.stage === "ready") return { open: true, step: null };
    return { open: false, step: (
      <>
        {it?.trading ? <EnableTradingBox item={it} id={market.slice(0, 6)} busy={m.busy !== null || accountBusy} connected={!!w.publicKey} wallet={w.publicKey} onEnable={(...a) => { setPressed(key); void m.enableTrading(...a); }} /> : <p data-testid="launcher-open-wait" role="status" className="text-[12px] text-[var(--text-secondary)]">{m.error ? `Your new market could not be read just now: ${m.error} It retries on its own.` : "Reading your new market…"}</p>}
        {mine && m.busy !== null && m.status && <p data-testid="launcher-open-status" role="status" aria-live="polite" className="mt-2 text-[12px] text-[var(--text-secondary)]">{m.status}</p>}
        {mine && m.busy === null && m.actionError && <p data-testid="launcher-open-error" role="alert" className="mt-2 text-[12px] text-[var(--short)]">{m.actionError}</p>}
      </>
    ) };
  };
  return (
    <PageShell testid="lean-create-page" eyebrow="LAUNCH" title={<><span className="font-normal">Launch a </span>Market</>} subtitle="Pick a token, set the dials, launch.">
      <DeploymentGate error={app.error} ready={!!app.adapter && app.addons.loaded}>
        {!ctx || !caps?.createMarket ? <Notice tone="warn" testid="lean-create-unavailable">Market creation is not available right now.</Notice> : (
          <div data-testid="lean-create-panel">
            <CreateMarketPanel ctx={ctx} opening={opening} />
            {review ? <details data-testid="lean-create-review" data-state={review.state} className="mt-4 text-[12px] text-[var(--text-secondary)]"><summary className="cursor-pointer">Launcher: {STATE_TEXT[review.state]}. Test network only.</summary><p className="mt-2 max-w-[75ch]">{review.note}</p></details> : null}
          </div>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
