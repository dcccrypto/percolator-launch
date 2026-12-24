"use client";

/**
 * /earn and /earn/<market> on the Lean engine: the market buffers (stakers' pool per market), and a line on market liquidity. Every
 * transaction runs through the buffer panel; nothing here builds an instruction.
 */
import { useMemo, type FC, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { ButtonLink } from "@/components/ui/Button";
import { BufferTranchePanel } from "@/components/lean/addons/BufferTranchePanel";
import { LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE } from "@/lib/engine/addons/views/enable";
import { reviewFor, STATE_TEXT } from "@/lib/engine/addons/review-status";
import { useLeanApp } from "../LeanAppProvider";
import { useOrderedMarkets } from "../shared";
import { MarketNotes } from "../../addons/UserTokenNotes";
import { DeploymentGate, Notice, PageShell, Panel, price, shortKey } from "../ui";

/** the review line of one add-on (same text as the old add-ons page) */
export const ReviewLine: FC<{ addon: string }> = ({ addon }) => {
  const r = reviewFor(addon);
  return r ? <p data-testid={`lean-review-${addon}`} data-state={r.state} className="text-[12px] text-[var(--text-dim)]">Test network only · {STATE_TEXT[r.state]} ({r.note})</p> : null;
};

const Risk: FC<{ testid: string; children: ReactNode }> = ({ testid, children }) => (
  <p data-testid={testid} className="text-[12px] text-[var(--text-secondary)]">{children}</p>
);

/** one short risk line in view; the full wording and the review status one click away */
const Section: FC<{ id: string; title: string; addon?: string; short: string; risk: ReactNode; children: ReactNode }> = ({ id, title, addon, short, risk, children }) => (
  <Panel testid={`lean-earn-${id}`} title={title}>
    <div className="flex flex-col gap-3">
      <details className="text-[12px] text-[var(--text-secondary)]">
        <summary className="cursor-pointer">{short}</summary>
        <div className="mt-2 flex max-w-[75ch] flex-col gap-2 border-l border-[var(--border)] pl-3">{risk}{addon ? <ReviewLine addon={addon} /> : null}</div>
      </details>
      {children}
    </div>
  </Panel>
);

export default function LeanEarn() {
  const params = useParams<{ slab?: string }>();
  const app = useLeanApp();
  const m = useOrderedMarkets();
  const raw = params?.slab ? decodeURIComponent(params.slab) : undefined;
  const valid = useMemo(() => { try { return raw ? new PublicKey(raw).toBase58() : null; } catch { return undefined; } }, [raw]);
  const it = useMemo(() => (valid && m.items ? m.items.find((x) => x.address.toBase58() === valid) ?? null : undefined), [valid, m.items]);
  const caps = app.addons.caps, ctx = app.addons.ctx;
  const any = !!caps && (caps.bufferTranche || caps.longTailVaultListed);

  return (
    <PageShell testid="lean-earn-page" eyebrow="EARN" title="Earn"
      subtitle="Stake test USDC into a market's buffer.">
      <Notice testid="lean-earn-notice">
        You can lose what you put in. No outside audit.{" "}
        <Link href="/earn/risk" data-testid="lean-earn-risk-link" className="underline">Risk disclosures</Link>
      </Notice>
      {raw ? (
        <Panel testid="lean-earn-market" title="Market">
          {valid === undefined ? <p className="text-[13px] text-[var(--text-secondary)]">That is not a market address.</p>
            : it ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><div data-testid="lean-earn-market-name" className="text-[15px] text-[var(--text)]">{m.nameOf(it)}</div><div className="text-[12px] text-[var(--text-dim)]">Mark <span data-testid="lean-earn-market-mark" className="tabular-nums">{price(it.markPrice)}</span></div><MarketNotes it={it} /></div>
                <div className="flex gap-2"><ButtonLink href={`/trade/${valid}`} size="sm">Trade</ButtonLink><ButtonLink href="/earn" size="sm">All buffers</ButtonLink></div>
              </div>
            ) : it === null ? <p className="text-[13px] text-[var(--text-secondary)]">Market {shortKey(valid!)} is not on this deployment.</p>
              : <p className="text-[13px] text-[var(--text-dim)]">Loading market…</p>}
          <p className="mt-2 text-[12px] text-[var(--text-dim)]">All buffers are listed below.</p>
        </Panel>
      ) : null}
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {app.addons.error ? <Notice tone="error" testid="lean-earn-addons-error">{app.addons.error} It retries on its own.</Notice> : null}
        {!app.addons.loaded && !app.addons.error ? <div data-testid="lean-earn-loading" className="h-32 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" /> : null}

        {ctx && caps?.bufferTranche ? (
          <Section id="buffer" title="Market buffers" addon="bufferTranche" short="Covers a market's losses after its creator. You can lose money." risk={<Risk testid="lean-earn-buffer-risk">
            Losses use the creator&apos;s share first, then yours.<br />
            To exit: request, wait, complete in the window. Losses can still hit while you wait.<br />
            Others&apos; stake in the pool does not protect you.
          </Risk>}><BufferTranchePanel ctx={ctx} /></Section>
        ) : null}

        <Section id="liquidity" title="Market liquidity" addon="limits" short="Earns the spread. Loses when traders win." risk={<Risk testid="lean-earn-liquidity-risk">
          Liquidity can lose money when traders win. You earn the spread; the trade fee goes to the market&apos;s fee account.
        </Risk>}>
          <p data-testid="lean-earn-liquidity-line" className="text-[13px] text-[var(--text-secondary)]">
            Added by a market&apos;s creator at launch. It is locked while anyone holds an open position there, and a stress limit can keep part of it in even after that. {LP_DEPOSIT_PAUSED ? <span data-testid="lean-earn-liquidity-paused">{LP_DEPOSIT_PAUSED_LINE}</span> : null}{" "}
            <Link href="/my-markets" data-testid="lean-earn-my-markets" className="underline">Go to My markets</Link>
          </p>
        </Section>

        {caps?.longTailVaultListed ? (
          <Panel testid="lean-earn-ltv" title="Long-tail vault">
            <div className="flex flex-col gap-3">
              <ReviewLine addon="ltv" />
              <p data-testid="lean-earn-ltv-state" className="text-[13px] text-[var(--text-secondary)]">Not offered in this beta. Its security review has not been accepted, so this app does not offer it.</p>
            </div>
          </Panel>
        ) : null}

        {app.addons.loaded && !any ? <Notice testid="lean-earn-none">No market buffers here yet.</Notice> : null}
      </DeploymentGate>
    </PageShell>
  );
}
