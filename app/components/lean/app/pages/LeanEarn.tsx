"use client";

/**
 * /earn and /earn/<market> on the Lean engine: the liquidity-provider hub. Sections show only when this deployment has them:
 * Earn vault tranches, Buffer deposits, the LP vault (PercolatorVault), and a line on market liquidity. Every transaction runs through the
 * existing panels / account actions; nothing here builds an instruction.
 */
import { useMemo, useState, type FC, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { Button, ButtonLink } from "@/components/ui/Button";
import { EarnTranchePanel } from "@/components/lean/addons/EarnTranchePanel";
import { BufferTranchePanel } from "@/components/lean/addons/BufferTranchePanel";
import { LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE } from "@/lib/engine/addons/views/enable";
import { reviewFor, STATE_TEXT } from "@/lib/engine/addons/review-status";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { useOrderedMarkets } from "../shared";
import { MarketNotes } from "../../addons/UserTokenNotes";
import { ActionStatus, ConnectPrompt, DeploymentGate, Notice, PageShell, Panel, Stat, StatGrid, inputCls, price, shortKey, usd } from "../ui";
import { vaultDepositBlocked, VAULT_DEPOSIT_QUEUED } from "@/lib/engine/core-rules";
import { BoxNote } from "@/components/lean/BoxNote";
import { useTypedAmount } from "@/hooks/lean/useTypedAmount";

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

const waitText = (slots: bigint) => `${Math.max(1, Math.ceil((Number(slots) * 0.4) / 60))} min`;

/** the PercolatorVault LP vault (the old lean-vault section) */
const LpVault: FC = () => {
  const a = useLeanAccount();
  const marketsBusy = useLeanMarkets().busy !== null;
  const v = a.vault;
  const lpBox = useTypedAmount("lp"), text = lpBox.text ?? "";
  const dec = a.quoteDecimals;
  const amount = parseUnits(text, dec);
  const busy = a.actions.busy !== null || marketsBusy;
  const r = v?.receipt ?? null;
  const depositBlocked = vaultDepositBlocked(r?.pendingWithdrawShares);
  if (!v) return null;
  return (
    <Section id="vault" title="Liquidity vault" short={`Backs trades. Its value falls when traders win. Withdrawals take about ${waitText(v.withdrawDelaySlots)}.`} risk={<>
      <Risk testid="lean-earn-vault-risk">The liquidity vault backs trades on this deployment, so its value can go down when traders win. Withdrawals are queued first and can be completed after about {waitText(v.withdrawDelaySlots)}. You can lose money.</Risk>
    </>}>
      <StatGrid>
        <Stat label="Vault size" value={usd(v.nav, 2, dec)} testid="lean-vault-nav" />
        <Stat label="Share price" value={`$${formatUnits(v.sharePriceE6, 6, 6)}`} testid="lean-vault-price" />
        <Stat label="Your value" value={r ? usd(r.value, 4, dec) : "–"} testid="lean-vault-value" />
        <Stat label="Queued withdrawal" value={r ? r.pendingWithdrawShares.toString() : "–"} testid="lean-vault-pending" />
      </StatGrid>
      {!a.wallet ? <ConnectPrompt what="deposit into the liquidity vault" testid="lean-earn-vault-connect" /> : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <input data-testid="lean-lp-input" aria-label="Amount to deposit (USDC)" className={`${inputCls} max-w-[180px]`} inputMode="decimal" placeholder="USDC" value={text} readOnly={lpBox.locked} onChange={(e) => lpBox.type(e.target.value)} />
            <Button data-testid="lean-lp-deposit" variant="glow" size="sm" disabled={lpBox.resting || busy || depositBlocked || !amount || amount <= 0n} onClick={() => amount && void a.actions.vaultDeposit(amount, lpBox.sending())}>Deposit</Button>
            <Button data-testid="lean-lp-request" size="sm" disabled={busy || !r || r.shares === 0n || r.pendingWithdrawShares > 0n} onClick={() => void a.actions.vaultRequestWithdraw()}>Request withdrawal</Button>
            <Button data-testid="lean-lp-withdraw" size="sm" disabled={busy || !r || r.pendingWithdrawShares === 0n} onClick={() => void a.actions.vaultWithdraw()}>Withdraw</Button>
          </div>
          <BoxNote boxes={[lpBox]} busy={busy} testid="lean-lp-wait" />
          {depositBlocked && <p data-testid="lean-lp-blocked" className="mt-2 text-[12px] text-[var(--warning)]">{VAULT_DEPOSIT_QUEUED}</p>}
          <p data-testid="lean-earn-vault-request-note" className="text-[12px] text-[var(--text-muted)]">A withdrawal request you leave open does not expire: you can complete it any time after the wait.</p>
          <ActionStatus status={a.actions.status} error={a.actions.error} testid="lean-earn-vault-status" />
        </div>
      )}
    </Section>
  );
};

export default function LeanEarn() {
  const params = useParams<{ slab?: string }>();
  const app = useLeanApp();
  const acct = useLeanAccount();
  const m = useOrderedMarkets();
  const raw = params?.slab ? decodeURIComponent(params.slab) : undefined;
  const valid = useMemo(() => { try { return raw ? new PublicKey(raw).toBase58() : null; } catch { return undefined; } }, [raw]);
  const it = useMemo(() => (valid && m.items ? m.items.find((x) => x.address.toBase58() === valid) ?? null : undefined), [valid, m.items]);
  const caps = app.addons.caps, ctx = app.addons.ctx;
  const any = !!caps && (caps.earnTranches || caps.bufferTranche || caps.longTailVaultListed) || !!acct.vault;

  return (
    <PageShell testid="lean-earn-page" eyebrow="EARN" title="Earn"
      subtitle="Back trades with test USDC and earn for the risk.">
      <Notice testid="lean-earn-notice">
        You can lose what you put in. Reviewed by us, not by an outside auditor.{" "}
        <Link href="/earn/risk" data-testid="lean-earn-risk-link" className="underline">Risk disclosures</Link>
      </Notice>
      {raw ? (
        <Panel testid="lean-earn-market" title="Market">
          {valid === undefined ? <p className="text-[13px] text-[var(--text-secondary)]">That is not a market address.</p>
            : it ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><div data-testid="lean-earn-market-name" className="text-[15px] text-[var(--text)]">{m.nameOf(it)}</div><div className="text-[12px] text-[var(--text-dim)]">Mark <span data-testid="lean-earn-market-mark" className="tabular-nums">{price(it.markPrice)}</span></div><MarketNotes it={it} /></div>
                <div className="flex gap-2"><ButtonLink href={`/trade/${valid}`} size="sm">Trade</ButtonLink><ButtonLink href="/earn" size="sm">All liquidity products</ButtonLink></div>
              </div>
            ) : it === null ? <p className="text-[13px] text-[var(--text-secondary)]">Market {shortKey(valid!)} is not on this deployment.</p>
              : <p className="text-[13px] text-[var(--text-dim)]">Loading market…</p>}
          <p className="mt-2 text-[12px] text-[var(--text-dim)]">The products below are pooled across the deployment, not split by market, so they are shown in full.</p>
        </Panel>
      ) : null}
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {app.addons.error ? <Notice tone="error" testid="lean-earn-addons-error">{app.addons.error} It retries on its own.</Notice> : null}
        {!app.addons.loaded && !app.addons.error ? <div data-testid="lean-earn-loading" className="h-32 animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" /> : null}

        {ctx && caps?.earnTranches ? (
          <Section id="tranches" title="Earn vault" addon="earn" short="Higher-risk shares take losses first. Both can lose money." risk={<Risk testid="lean-earn-classes-risk">
            Lower-risk shares lose value only after the higher-risk shares are used up. They can still lose. Higher-risk shares take losses first and get what is left.
            Withdrawals are set aside when you ask, paid in batches, and can be collected after a batch delay. What you get is worked out when you collect and can be less than the amount shown.
          </Risk>}><EarnTranchePanel ctx={ctx} /></Section>
        ) : null}

        {ctx && caps?.bufferTranche ? (
          <Section id="buffer" title="Buffer deposits" addon="bufferTranche" short="Covers a market's losses after its creator's share. You can lose money." risk={<Risk testid="lean-earn-buffer-risk">
            Your deposit joins this market&apos;s loss buffer. When Core charges a loss to the buffer, the creator&apos;s share is used first, then yours. That is the order only: you can still lose money, including to token-issuer actions.
            To exit, request an exit, wait the delay, then complete it within the window or start again. You stay exposed to charged losses while you wait, and you get the lower of your current value and the value your shares had when the batch was set up.
            Others may stake in the same pool and leave at any time; their stake is not counted as protection for you. The creator&apos;s share stays in while stakers are in and a position is open.
          </Risk>}><BufferTranchePanel ctx={ctx} /></Section>
        ) : null}

        <LpVault />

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

        {app.addons.loaded && !any && !acct.vault ? <Notice testid="lean-earn-none">This deployment has no Earn vault, buffer or liquidity vault configured.</Notice> : null}
        <p className="text-[11px] text-[var(--text-dim)]">Want to stake into a market&apos;s buffer pool? See <Link href="/stake" className="underline">Stake</Link>.</p>
      </DeploymentGate>
    </PageShell>
  );
}
