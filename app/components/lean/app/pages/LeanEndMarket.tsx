"use client";

/** /trade/<market>/end: the emergency way out, on a page of its own. Nothing in Close or in the order ticket leads here. Every press asks the chain for a close first (endMarketFlow). */
import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { CloseAnswerBox, usdText } from "@/components/lean/CloseAnswerBox";
import { ageOf } from "@/lib/engine/addons/views/market-stale";
import { priceText } from "@/lib/engine/addons/views/close";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { useOrderedMarkets } from "../shared";
import { ActionStatus, DeploymentGate, inputCls } from "../ui";

export const END_WORD = "END";
export default function LeanEndMarket() {
  const slab = decodeURIComponent(useParams<{ slab?: string }>()?.slab ?? ""), app = useLeanApp(), m = useOrderedMarkets(), account = useLeanAccount();
  const [typed, setTyped] = useState("");
  const it = m.items?.find((x) => x.address.toBase58() === slab), name = it ? m.nameOf(it) : "this market", busy = m.busy !== null || account.actions.busy !== null;
  const check = it?.riskCfg && m.endCheck?.cfg.equals(it.riskCfg) ? m.endCheck.check : null;
  const none = !m.items ? "Loading…" : !it ? "Market not found." : !account.wallet ? null : !it.position || !it.riskCfg ? "You have no position on this market, so there is nothing here for you to do." : null;
  return (
    <div data-testid="lean-end-page" className="mx-auto max-w-[640px] px-4 py-8 text-[14px]">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        <h1 className="text-[20px] font-semibold">Emergency: end this market</h1>
        <p className="mt-3">This ends {name} for everyone, for good: nobody can trade on it again. It is the last way out when a market has no live price and your position cannot close.</p>
        {none ? <p data-testid="lean-end-none" className="mt-3 text-[var(--text-secondary)]">{none}</p> : !account.wallet ? <div className="mt-4"><ConnectButton /></div> : check ? (
          <div data-testid="lean-end-check" className="mt-4 space-y-3">
            <p>No close of your position goes through now, also not with the USDC in your wallet.{check.money && " With more USDC there it may close without ending the market."} If you end the market, your position closes at the last price, {priceText(check.mark)}{ageOf(it!)}, and {usdText(check.capital)} is free in your account.{check.pending > 0n && ` Your gain of ${usdText(check.pending)} is paid when the market is settled, and can come to less.`}</p>
            <label className="block">Type {END_WORD} to confirm<input data-testid="lean-end-word" className={`${inputCls} mt-1 w-full`} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} /></label>
            <Button variant="destructive" data-testid="lean-end-market" disabled={busy || typed.trim().toUpperCase() !== END_WORD} loading={m.busy === "end market"} onClick={() => { setTyped(""); void m.endMarket(it!.riskCfg!, true); }}>End {name} for everyone</Button>
          </div>
        ) : <Button className="mt-4" variant="secondary" data-testid="lean-end-start" disabled={busy} loading={m.busy === "end market"} onClick={() => void m.endMarket(it!.riskCfg!)}>Check whether my position can still close</Button>}
        <ActionStatus status={m.status} error={m.actionError} testid="lean-end-status" />
        {it?.riskCfg && <CloseAnswerBox m={m} busy={busy} on={it.riskCfg} />}
        <p className="mt-6"><Link className="underline" href={`/trade/${slab}`}>Back to the market</Link></p>
      </DeploymentGate>
    </div>
  );
}
