"use client";

/** /create on the Lean engine: launch a market on any token (LaunchTokenPanel), with the wallet's USDC, the faucet and the wallet's markets that are not open yet. `?mint=` looks a token up at once. */
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { LaunchTokenPanel } from "../../addons/LaunchTokenPanel";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";
import { isCreator, useOrderedMarkets } from "../shared";
import { DeploymentGate, Notice, PageShell } from "../ui";

export default function LeanCreate() {
  const app = useLeanApp();
  const wallet = useWalletCompat().publicKey ?? null;
  const m = useOrderedMarkets();
  const a = useLeanAccount();
  const faucet = useLeanAppFaucet();
  const mint = useSearchParams()?.get("mint") ?? null;
  const { ctx, caps } = app.addons;
  // only a market that was never opened: one whose creator took the liquidity out is on My markets
  const unopened = m.ordered.flatMap((it) => (it.record && it.mint && it.trading?.stage === "no-risk" && marketGroup(it) !== "ended" && isCreator(it, wallet)
    ? [{ market: it.address.toBase58(), record: it.record.toBase58(), mint: it.mint, symbol: m.nameOf(it) }] : []));
  // newest first, for the start page: only markets that are open and trade
  const latest = m.ordered.filter((it) => !!it.mint && it.launchSlot != null && marketGroup(it) === "live")
    .sort((a, b) => (a.launchSlot! > b.launchSlot! ? -1 : 1)).filter((it, i, all) => all.findIndex((x) => x.mint === it.mint) === i).slice(0, 5) // one line per token
    .map((it) => ({ market: it.address.toBase58(), mint: it.mint ?? null, symbol: m.nameOf(it), liquidity: it.trading ? it.trading.lpEquity : null, age: it.nowSlot > it.launchSlot! ? it.nowSlot - it.launchSlot! : null }));
  const marketsOn = (x: string) => m.ordered.filter((it) => it.mint === x && marketGroup(it) === "live").map((it) => ({ address: it.address.toBase58(), name: m.nameOf(it) }));
  const testUsdc = faucet.enabled ? (
    <span className="flex items-center gap-2 text-[12px]">
      <Button size="sm" variant="glow" data-testid="lean-faucet" loading={faucet.busy} disabled={faucet.busy} onClick={() => void faucet.claim().then(() => a.refresh())}>Get test USDC</Button>
      {faucet.msg && <span data-testid="lean-faucet-msg">{faucet.msg}</span>}
    </span>
  ) : undefined;
  return (
    <PageShell testid="lean-create-page" eyebrow="LAUNCH" title={<><span className="font-normal">Launch a </span>Market</>} subtitle="A perpetual market on a Solana token, set up by you: pick the token, choose your money, press once.">
      <DeploymentGate error={app.error} ready={!!app.adapter && app.addons.loaded}>
        {!ctx || !caps?.tokenMarkets ? <Notice tone="warn" testid="lean-create-unavailable">Launching a market is not available right now.</Notice> : (
          <LaunchTokenPanel ctx={ctx} mint={mint} marketsOn={marketsOn} unopened={unopened} latest={latest} usdcBalance={wallet ? a.tokenBalance : undefined} faucet={testUsdc} onOpened={() => { void m.refresh(); void a.refresh(); }} />
        )}
      </DeploymentGate>
    </PageShell>
  );
}
