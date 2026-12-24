"use client";

/**
 * Earn: deposit USDC into an Earn vault and get shares in one of two classes; withdraw in batches. Words on screen follow the app's plain-language rule
 * (lower-risk / higher-risk shares, "set aside", "batch"). The numbers are the program's own pricing (SDK `earn-flow`), read from one batched request.
 * A vault that does not match this deployment's pinned programs is listed as "Not verified" and offers no action.
 */
import { FC } from "react";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useEarnTranches, type EarnTrancheData } from "@/hooks/lean/addons/useEarnTranches";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { depositAccountRefusal, depositRefusal, exitRefusal, reachOf, TOO_SPREAD, type UserEarn } from "@percolator/lean";
import { EarnClass, slotsToText, type TicketRow, type TrancheCard } from "@/lib/engine/addons/earn/tranche";
import { CANCEL_LATER, OWN_FIRST, ownFirst } from "@/lib/engine/addons/earn/tranche-flows";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { Fold, useFoldMemory, type FoldMemory } from "./Fold";
import { useChoice, useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
/** "10299.99" -> "10,299.99" (the integer part grouped in thousands) */
export const groupThousands = (n: string) => n.replace(/^(-?)(\d+)/, (_m, sign: string, int: string) => sign + int.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "-" : `$${groupThousands(formatUnits(v, 6, f))}`);
/** an amount to be paid: never "$0.00" for something */
const pay = (v: bigint) => (v > 0n && v < 10_000n ? "less than $0.01" : usd(v));
const sh = (v: bigint) => formatUnits(v, 6, 6);
const price = (e6: bigint) => `${formatUnits(e6, 6, 6)} USDC per share`;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const className = (cls: number) => (cls === EarnClass.senior ? "lower-risk" : "higher-risk");

const ticketLine = (t: TicketRow, slot: bigint) => {
  const s = t.status;
  const what = `${sh(t.ticket.shares)} ${className(t.ticket.cls)} shares`;
  const worth = t.estimate === 0n ? "worth $0.00 now" : t.estimate < 10_000n ? pay(t.estimate) : `about ${usd(t.estimate)}`;
  if (s.kind === "waiting") return `${what}: set aside, waiting for the next batch (${t.estimate === 0n ? worth : `worth ${worth}`})`;
  const back = t.returning > 0n ? ` ${sh(t.returning)} of these shares did not fit into the batch: they come back to you when you collect.` : "";
  if (s.kind === "next-batch") return `${what}: not collected in time, waiting for the next batch (${worth}). Start a withdrawal batch to move it on.${back}`;
  if (s.kind === "settled") {
    if (s.full && t.estimate > 0n) return `${what}: ready to collect (${worth}).${back}`;
    const soon = slotsToText(s.finalAfter > slot ? s.finalAfter - slot : 0n);
    const wait = s.final ? "" : !s.payable ? ` It can be collected once all of it is here, or as it is in about ${soon}.` : ` You can wait up to about ${soon} for the rest; after that anyone can have it paid to you as it is.`;
    if (t.estimate === 0n) return `${what}: the batch was paid out, but the money has not arrived here yet (up to ${pay(s.owed)}).${s.final ? " Worth $0.00 now." : " Check again later."}${back}`;
    return `${what}: ${pay(t.estimate)} of up to ${pay(s.owed)} is here. The rest may be a loss the vault took, or money that is still on its way.${wait}${back}`;
  }
  const by = t.collectBySlot;
  if (s.kind === "queued") return `${what}: in a batch, ready in about ${slotsToText(s.slotsLeft)} (${worth}). ${by === null ? "" : `Collect it within about ${slotsToText(by - s.unlockSlot)} after that, or it moves to the next batch.`}${back}`;
  if (t.blocked) return `${what}: ready (${worth}), but it cannot be collected here now.${back}`;
  const line = `${t.estimate === 0n ? `${what}: worth $0.00 now.` : `${what}: ready to collect (${worth}).`}${back}`;
  if (by === null) return line;
  return `${line} ${slot <= by ? `Collect within about ${slotsToText(by - slot)}, or it moves to the next batch.` : "The collect time has passed: it can move to the next batch at any moment."}`;
};
/** the wallet's usual account takes no payment for it any more: said before the press, with where the payment goes */
const paidElsewhere = (t: TicketRow, u: UserEarn): string | null => {
  const usdc = t.launched && u.into.quote.make !== "ata", shares = t.launched ? t.ticket.state === 0 && t.returning > 0n && u.into.junior.make !== "ata" : u.into[t.ticket.cls === EarnClass.senior ? "senior" : "junior"].make !== "ata";
  if (!usdc && !shares) return null;
  return `Your ${usdc && shares ? "USDC and share accounts belong" : `${usdc ? "USDC" : "share"} account belongs`} to another wallet now, or ${usdc && shares ? "are" : "is"} frozen. ${t.launched ? "Collect pays" : "Cancel pays the shares back"} into another account of your wallet. If you did not change that yourself, somebody else may have access to your wallet.`;
};
/** settled, and less is there than is owed: collecting gives up the rest, so it has its own button */
const isShort = (t: TicketRow) => t.status.kind === "settled" && t.status.payable && !t.status.full && t.estimate > 0n && t.blocked === null;
const canCollect = (t: TicketRow) => t.estimate > 0n && t.blocked === null && (t.status.kind === "ready" || (t.status.kind === "settled" && t.status.full && t.status.payable));

/** worth something, but less than the screen can show */
const isTiny = (t: TicketRow) => canCollect(t) && t.estimate < 10_000n;

/** the time to collect is over and somebody has not: what Close batch does then */
const OVERDUE = {
  settle: "The time to collect is over, but some withdrawals in this batch are not collected. Close batch has all of them paid out at today's value, at most the value when the batch started. After that everybody can collect.",
  pay: "The time to collect is over, but some withdrawals in this batch are not collected. Close batch pays them to their owners first. That can take more than one press.",
};

const NOT_NOTED = "Somebody had this batch paid out. Close batch puts that on record, so that the time after which it can be collected as it is starts to count.";

const Vault: FC<{ card: TrancheCard; s: EarnTrancheData; connected: boolean; only?: boolean; folds: FoldMemory }> = ({ card, s, connected, only, folds }) => {
  const a = card.entry.address.toBase58(), v = card.view, u = card.user;
  const [klass, setKlass] = useChoice(`earn-cls:${a}`, "", String(EarnClass.senior)), cls = Number(klass);
  const depBox = useTypedAmount(`earn-dep:${a}`), sharesBox = useTypedAmount(`earn-out:${a}`), dep = depBox.text ?? "", shares = sharesBox.text ?? "";
  if (!v) {
    return (
      <section data-testid={`earn-${a}`} data-state="unverified" className={box}>
        <h3 className="text-[15px] font-semibold">Earn vault {short(a)}</h3>
        <p data-testid={`earn-unverified-${a}`} className="text-[13px]">Not verified: this vault does not match this deployment, so nothing can be done with it here.</p>
        <details className="text-[12px] text-[var(--text-muted)]"><summary>Details</summary><ul>{card.entry.problems.map((p) => <li key={p}>{p}</li>)}</ul></details>
      </section>
    );
  }
  const amount = parseUnits(dep, 6), want = parseUnits(shares, 6), busy = s.busy !== null;
  const noDeposit = v.deposit.open && amount && amount > 0n ? depositRefusal(v, cls, amount) ?? (u && depositAccountRefusal(u.given, cls)) ?? (u && amount > u.quoteBalance ? "You do not have enough USDC for this deposit." : u && amount > reachOf(u.accounts.quote) ? TOO_SPREAD : null) : null;
  const held = cls === EarnClass.senior ? u?.seniorShares : u?.juniorShares, tooMany = want && held !== undefined && want > held ? "You do not have that many of these shares." : want && u && want > reachOf(cls === EarnClass.senior ? u.accounts.senior : u.accounts.junior) ? TOO_SPREAD : want && want > 0n && v.exits.open ? exitRefusal(v, cls, want) : null;
  const elsewhere = u ? u.accounts.quote.reduce((x, y) => (y.main ? x : x + y.amount), 0n) : 0n;
  const mine = ownFirst(v, u), reason = v.overdue ? OVERDUE[v.overdue] : v.settled && !v.settled.recorded ? NOT_NOTED : v.closeReason;
  const ready = u?.tickets.filter((t) => canCollect(t) || isShort(t)) ?? [];
  const own = !!u && (u.tickets.length > 0 || u.seniorShares > 0n || u.juniorShares > 0n);
  return (
    <section data-testid={`earn-${a}`} data-state="verified" className="rounded-sm border border-[var(--border)]">
      <Fold id={a} memory={folds} start={!!(only || own)} summaryClass="grid cursor-pointer list-none grid-cols-2 items-center gap-x-4 gap-y-1 px-4 py-3 text-[13px] hover:bg-[var(--bg-elevated)] sm:grid-cols-[1.4fr_1fr_1fr_auto]" summary={<>
        <h3 className="text-[14px] font-semibold">Earn vault {short(a)}</h3>
        <span className="text-right sm:text-left"><span className="mr-2 text-[11px] text-[var(--text-dim)]">Value</span><span data-testid={`earn-nav-${a}`} className="tabular-nums">{usd(v.nav)}</span></span>
        <span><span className="mr-2 text-[11px] text-[var(--text-dim)]">Yours</span><span className="tabular-nums">{u ? usd(u.seniorValue + u.juniorValue) : "-"}</span></span>
        <span className="text-right text-[12px] text-[var(--text-secondary)]">{v.deposit.open ? "Deposits open" : "Deposits closed"} <span aria-hidden className="ml-1 inline-block transition-transform group-open:rotate-90">›</span></span>
      </>}>
      <div className="border-t border-[var(--border)] p-4">
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[auto_1fr_auto_1fr] [&>dt]:text-[var(--text-dim)] [&>dd]:tabular-nums">
        <dt>Lower-risk share price</dt><dd data-testid={`earn-price-senior-${a}`}>{price(v.senior.priceE6)}</dd>
        <dt>Your lower-risk shares</dt><dd data-testid={`earn-mine-senior-${a}`}>{u ? `${sh(u.seniorShares)} (${usd(u.seniorValue)})` : "-"}</dd>
        <dt>Higher-risk share price</dt><dd data-testid={`earn-price-junior-${a}`}>{price(v.junior.priceE6)}</dd>
        <dt>Your higher-risk shares</dt><dd data-testid={`earn-mine-junior-${a}`}>{u ? `${sh(u.juniorShares)} (${usd(u.juniorValue)})` : "-"}</dd>
        <dt>Your USDC</dt><dd data-testid={`earn-mine-usdc-${a}`}>{u ? `${pay(u.quoteBalance)}${elsewhere > 0n ? ` (${pay(elsewhere)} of it in another account of this wallet; you can use it here)` : ""}` : "-"}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <label className="text-[12px]">Shares
          <select data-testid={`earn-class-${a}`} aria-label="Share class" className={input} value={cls} disabled={depBox.locked || sharesBox.locked} onChange={(e) => setKlass(e.target.value)}>
            <option value={EarnClass.senior}>Lower-risk shares</option>
            <option value={EarnClass.junior}>Higher-risk shares</option>
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Deposit (USDC)<input data-testid={`earn-deposit-amount-${a}`} className={input} inputMode="decimal" placeholder="Amount in USDC" value={dep} readOnly={depBox.locked} onChange={(e) => depBox.type(e.target.value)} /></label>
          <button data-testid={`earn-deposit-${a}`} className={btn} disabled={depBox.resting || !connected || busy || !v.deposit.open || !amount || amount <= 0n || noDeposit !== null} onClick={() => amount && void s.deposit(v, cls, amount, depBox.sending())}>Deposit</button>
        </div>
        <p data-testid={`earn-exit-terms-${a}`} className="text-[12px]">Withdrawals take time{v.cfg.withdrawDelay > 0n ? ` (about ${slotsToText(v.cfg.withdrawDelay)} after a batch starts)` : ""} and are blocked while the vault behind has open trades.</p>
        {!v.deposit.open && <p data-testid={`earn-deposit-reason-${a}`} className="text-[12px]">{v.deposit.reason}</p>}
        {noDeposit && <p data-testid={`earn-deposit-refusal-${a}`} className="text-[12px]">{noDeposit}</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Withdraw (shares)<input data-testid={`earn-exit-shares-${a}`} className={input} inputMode="decimal" placeholder="Number of shares" value={shares} readOnly={sharesBox.locked} onChange={(e) => sharesBox.type(e.target.value)} /></label>
          <button data-testid={`earn-exit-${a}`} className={btn} disabled={sharesBox.resting || !connected || busy || !v.exits.open || !want || want <= 0n || tooMany !== null} onClick={() => want && void s.requestExit(v, cls, want, sharesBox.sending())}>Request withdrawal</button>
        </div>
        <BoxNote boxes={[depBox, sharesBox]} busy={busy} testid={`earn-wait-box-${a}`} />
        {tooMany && <p data-testid={`earn-exit-refusal-${a}`} className="text-[12px]">{tooMany}</p>}
        {!v.exits.open && <p data-testid={`earn-exits-reason-${a}`} className="text-[12px]">{v.exits.reason}</p>}
      </div>
      {u && u.tickets.length > 0 && (
        <ul data-testid={`earn-tickets-${a}`} className="mt-3 flex flex-col gap-2 text-[13px]">
          {u.tickets.map((t) => {
            const k = t.address.toBase58(), elsewhere = paidElsewhere(t, u);
            return (
              <li key={k} data-testid={`earn-ticket-${k}`} data-state={t.status.kind} className="flex flex-wrap items-center gap-2">
                <span>{ticketLine(t, v.slot)}</span>
                <button data-testid={`earn-cancel-${k}`} className={btn} disabled={busy || !t.cancelable} onClick={() => void s.cancelExit(v, t)}>Cancel</button>
                {t.closableEmpty ? (
                  <>
                    <button data-testid={`earn-close-empty-${k}`} className={btn} disabled={!connected || busy} onClick={() => void s.collect(v, t)}>Close</button>
                    <span data-testid={`earn-empty-warning-${k}`} className="w-full text-[12px] text-[var(--warning)]">
                      Closing pays nothing and cannot be undone.{t.status.kind === "settled" ? " The money could still arrive, so you may want to wait." : v.withdrawDelay === 0n ? " The value could come back, so you may want to wait." : ""}
                    </span>
                  </>
                ) : isShort(t) && t.status.kind === "settled" ? (
                  <>
                    <button data-testid={`earn-take-${k}`} className={btn} disabled={!connected || busy} onClick={() => void s.takeLess(v, t)}>Take {pay(t.estimate)} now</button>
                    <span data-testid={`earn-take-warning-${k}`} className="w-full text-[12px] text-[var(--warning)]">Taking it now gives up the other {pay(t.status.owed - t.estimate)} for good, even if it arrives later.</span>
                  </>
                ) : (
                  <button data-testid={`earn-collect-${k}`} className={btn} disabled={busy || !canCollect(t)} onClick={() => void s.collect(v, t)}>{isTiny(t) ? "Collect less than $0.01" : "Collect"}</button>
                )}
                {isTiny(t) && (
                  <span data-testid={`earn-tiny-warning-${k}`} className="w-full text-[12px] text-[var(--warning)]">
                    This pays less than $0.01, closes the withdrawal and cannot be undone.{t.status.kind !== "settled" && v.withdrawDelay === 0n ? " The value could come back, so you may want to wait." : ""}
                  </span>
                )}
                {t.blocked && t.blocked !== v.exits.reason && <span data-testid={`earn-blocked-${k}`} className="w-full text-[12px] text-[var(--warning)]">{t.blocked}</span>}
                {elsewhere && <span data-testid={`earn-elsewhere-${k}`} className="w-full text-[12px] text-[var(--warning)]">{elsewhere}</span>}
                {!t.launched && !t.cancelable && !t.blocked && t.ticket.cls === EarnClass.junior && (
                  <span data-testid={`earn-cancel-later-${k}`} className="w-full text-[12px] text-[var(--text-muted)]">{CANCEL_LATER}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button data-testid={`earn-launch-${a}`} className={btn} disabled={!connected || busy || !v.exits.open || !v.launch.ticketsWaiting || mine} onClick={() => void s.launchBatch(v)}>
          Start withdrawal batch{v.launch.ticketsWaiting && !v.launch.windowOpen ? ` (may have to wait up to ${slotsToText(v.launch.opensInSlots)})` : ""}
        </button>
        <button data-testid={`earn-close-${a}`} className={btn} disabled={!connected || busy || !(v.closable || v.overdue) || mine} onClick={() => void s.closeBatch(v)}>Close batch</button>
      </div>
      {v.launch.ticketsWaiting && v.exits.open && <p data-testid={`earn-launch-cost-${a}`} className="mt-1 text-[12px] text-[var(--text-muted)]">Whoever starts a batch pays the network fees. If somebody who gets shares or money has no account for them, that includes about 0.002 SOL for a new account, which then belongs to them.</p>}
      {v.launch.payFirst && <p data-testid={`earn-pay-first-${a}`} className="mt-1 text-[12px]">Some owners have not collected their withdrawals from the last batch. {mine ? OWN_FIRST : "Starting the next one pays them first. That can take more than one press."}</p>}
      {v.launch.reason && <p data-testid={`earn-launch-reason-${a}`} className="mt-1 text-[12px]">{v.launch.reason}</p>}
      {reason && <p data-testid={`earn-close-reason-${a}`} className="mt-1 text-[12px]">{reason}{v.overdue === "pay" && mine ? ` ${OWN_FIRST}` : ""}</p>}
      {ready.length > 0 && <p data-testid={`earn-ready-${a}`} className="mt-2 text-[12px]">{ready.length} withdrawal(s) ready to collect.</p>}
      <details data-testid={`earn-rules-${a}`} className="mt-3 text-[12px] text-[var(--text-muted)]">
        <summary className="cursor-pointer">How gains, losses and withdrawals work</summary>
        <p className="mt-2 max-w-[75ch]">
          Higher-risk shares take losses first. Lower-risk shares lose value only after the higher-risk shares are used up, and any recovery restores them first. When an update records the vault&apos;s value above its previous recorded best (deposits and withdrawals do not count), lower-risk shares gain {Number(v.cfg.seniorTargetBps) / 100}% of their proportional share of the amount above it and higher-risk shares keep the rest.
          Withdrawals are set aside when you ask, paid in batches, and can be collected about {slotsToText(v.cfg.withdrawDelay)} after a batch starts.
          {v.withdrawDelay > 0n ? ` While another batch is open yours has to wait for it: up to about ${slotsToText(v.cfg.withdrawDelay + v.cfg.exitWindow)} more.` : ""}
          {v.withdrawDelay > 0n ? " You get the lower of the value when you collect and the value when the batch started." : " You get the value at the time you collect, which can be lower than shown."}
          {" While the vault behind it holds open trades, withdrawals cannot be requested, started or collected here."}
        </p>
      </details>
      </div>
      </Fold>
    </section>
  );
};

/** the list + status line (separate from the hook so tests can feed it data) */
export const EarnTrancheList: FC<{ data: EarnTrancheData; connected: boolean }> = ({ data, connected }) => {
  const folds = useFoldMemory();
  if (data.error && !data.cards) return <div data-testid="earn-unavailable" className={`${box} text-[13px]`}>{friendlyRpcError(data.error)} It retries on its own.</div>;
  if (!data.cards) return <div data-testid="earn-loading" className={box}>Loading Earn…</div>;
  return (
    <div data-testid="earn-panel" className="flex flex-col gap-3">
      {(data.actionError || data.status) && <div data-testid="earn-status" data-kind={data.actionError ? "error" : "ok"} className={`${box} text-[13px]`} role="status">{data.actionError ?? data.status}</div>}
      {data.cards.length === 0 && <p data-testid="earn-empty" className="text-[13px]">No Earn vault has been created on this deployment yet.</p>}
      {/* vaults that work first; the ones that do not match this deployment (nothing can be done with them) are one collapsed line, not a card each */}
      {data.cards.filter((c) => c.view).map((c, _i, all) => <Vault folds={folds} key={c.entry.address.toBase58()} card={c} s={data} connected={connected} only={all.length === 1} />)}
      {(() => {
        const bad = data.cards.filter((c) => !c.view);
        const cards = bad.map((c) => <Vault folds={folds} key={c.entry.address.toBase58()} card={c} s={data} connected={connected} />);
        return bad.length <= 1 ? cards : (
          <details data-testid="earn-unverified-group" className={box}>
            <summary className="cursor-pointer text-[13px]">{bad.length} other vaults: not from this deployment</summary>
            <div className="mt-3 flex flex-col gap-3">{cards}</div>
          </details>
        );
      })()}
    </div>
  );
};

export const EarnTranchePanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = useEarnTranches(ctx, wallet.publicKey);
  return <EarnTrancheList data={data} connected={!!wallet.publicKey} />;
};
