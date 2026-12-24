"use client";

/**
 * Buffer deposits (BufferTranche): deposit USDC into a market's buffer next to its creator's first-loss share, and withdraw later.
 * The terms come from the program's own client: every line of `trancheDisclosure` is there, verbatim and in full (folded), BEFORE the deposit button, and
 * what a typed deposit would be worth comes from `mintQuote` (the quote the deposit is bound to; its share lines, `mintLines`, are folded under it).
 * The program counts shares; the page shows and takes USDC (`sharesFor`). A tranche that does not
 * match this deployment is listed "Not verified" and offers no action. Wording of the surrounding text follows the app's plain-language rule.
 */
import { FC, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useBufferTranches, type BufferTrancheData } from "@/hooks/lean/addons/useBufferTranches";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { CLOSED_TEXT, bt, isUnreadCard, refusalText, slotsToText, type BtCard, type ReceiptRow } from "@/lib/engine/addons/btranche/tranche";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { Fold, useFoldMemory, type FoldMemory } from "./Fold";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** a market's display name by its address; null = not in the list (yet) */
type NameOf = (market: PublicKey) => string | null;
/** what the user has typed in one buffer's two boxes, in USDC; `out` = MAX: everything, whatever it is worth by then */
type Draft = { dep: string; out: string };
const MAX = "max";
/** the shares to take out for a typed USDC amount: every share for Max or for the whole value, never more than asked otherwise; null = not a usable amount */
export function sharesFor(out: string, held: bigint, b: bt.MintBooks, dec: number): bigint | null {
  if (out === MAX) return held > 0n ? held : null;
  const want = parseUnits(out, dec);
  if (!want || want <= 0n || b.seniorShares <= 0n || b.L.sv <= 0n) return null;
  const value = bt.seniorRedeem(held, b.seniorShares, b.L.sv);
  if (want > value) return null;
  const n = want === value ? held : (want * b.seniorShares) / b.L.sv;
  return n > 0n ? n : null;
}
type Drafts = { get: (a: string) => Draft; set: (a: string, d: Partial<Draft>) => void };

const Tranche: FC<{ card: BtCard; s: BufferTrancheData; connected: boolean; drafts: Drafts; only?: boolean; folds: FoldMemory; /** the name of the market it protects ("BTC-PERP") */ market?: string | null }> = ({ card, s, connected, drafts, only, folds, market }) => {
  const a = card.address.toBase58(), v = card.view, q = card.quote;
  const { dep, out } = drafts.get(a), setDep = (dep: string) => drafts.set(a, { dep }), setOut = (out: string) => drafts.set(a, { out });
  if (!v || !q) {
    return (
      <section data-testid={`bt-${a}`} data-state="unverified" className={box}>
        <h3 className="text-[15px] font-semibold">Buffer {short(a)}</h3>
        <p data-testid={`bt-unverified-${a}`} className="text-[13px]">Not verified. No actions here.</p>
        <details className="text-[12px] text-[var(--text-muted)]"><summary>Details</summary><ul>{card.problems.map((p) => <li key={p}>{p}</li>)}</ul></details>
      </section>
    );
  }
  const dec = v.decimals ?? 6, busy = s.busy !== null;
  const atoms = parseUnits(dep, dec);
  const mq = atoms && atoms > 0n ? bt.mintQuote(q.books, atoms) : null;
  const refusal = card.closed ? CLOSED_TEXT : mq ? refusalText(mq.refusal, q.depositsBlocked) : q.depositsBlocked ? refusalText(null, true) : null;
  const tooSmall = atoms !== null && atoms > 0n && atoms < v.cfg.minDeposit;
  const first = v.imReceipt === null;
  const canDeposit = connected && !busy && !!atoms && atoms > 0n && !refusal && !tooSmall && !first;
  const U = (n: bigint) => `${bt.fmtUnits(n, v.decimals)} USDC`;
  const stakes = card.receipts.filter((r) => r.receipt.shares > 0n || r.receipt.pending > 0n); // an emptied one has nothing to show or do
  const free = stakes.filter((r) => r.receipt.pending === 0n);
  // each deposit is a stake of its own, and each is withdrawn by its own button
  const biggest = free.reduce((n, r) => { const w = valueOf(r, q.books); return w > n ? w : n; }, 0n), typedOut = out === MAX ? null : parseUnits(out, dec);
  const exitNote = typedOut !== null && typedOut > biggest ? (free.length > 1 ? `Your largest stake here holds about ${U(biggest)}. Withdraw them one by one.` : `Your stake holds about ${U(biggest)}.`)
    : free.length > 1 ? "You have several stakes here. Each is withdrawn on its own." : null;
  return (
    <section data-testid={`bt-${a}`} data-state="verified" className="rounded-sm border border-[var(--border)]">
      <Fold id={a} memory={folds} start={!!(stakes.length > 0 || only)} summaryClass="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-[13px] hover:bg-[var(--bg-elevated)]" summary={<>
        <h3 data-testid={`bt-name-${a}`} className="text-[14px] font-semibold">{market ? <>{market} <span className="font-normal text-[12px] text-[var(--text-muted)]">buffer {short(a)}</span></> : <>Buffer {short(a)}</>}</h3>
        <span className="text-[12px] text-[var(--text-secondary)]">{card.closed || q.depositsBlocked ? "Deposits closed" : first ? "Waiting for its creator" : "Deposits open"} <span aria-hidden className="ml-1 inline-block transition-transform group-open:rotate-90">›</span></span>
      </>}>
      <div className="border-t border-[var(--border)] p-4">
      <p className="mb-1 text-[12px]">Losses use the creator's share first, then yours. You can lose money.</p>
      <p data-testid={`bt-wait-${a}`} className="mb-2 text-[12px] text-[var(--text-secondary)]">To withdraw: request, wait about {slotsToText(v.cfg.exitDelay)}, then finish within {slotsToText(v.cfg.exitWindow)}. Losses still count while you wait.</p>
      <details className="mb-3">
        <summary className="cursor-pointer text-[13px] font-semibold">Terms of this buffer</summary>
        <ul data-testid={`bt-disclosure-${a}`} tabIndex={0} aria-label="Terms of this buffer" className="mt-2 max-h-56 list-disc overflow-y-auto rounded-sm border border-[var(--border)] py-2 pl-7 pr-3 text-[12px]">
          {q.disclosure.map((line, i) => <li key={i} data-testid={`bt-disclosure-line-${a}-${i}`}>{line}</li>)}
        </ul>
      </details>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Deposit (USDC)<input data-testid={`bt-deposit-amount-${a}`} className={input} inputMode="decimal" placeholder="Amount in USDC" value={dep} onChange={(e) => setDep(e.target.value)} /></label>
          <button data-testid={`bt-deposit-${a}`} className={btn} disabled={!canDeposit} onClick={() => atoms && void s.deposit(card, atoms)}>Deposit</button>
        </div>
        {first && <p data-testid={`bt-first-${a}`} className="text-[12px]">No deposits yet. The creator goes first.</p>}
        {tooSmall && <p data-testid={`bt-small-${a}`} className="text-[12px]">The smallest deposit here is {U(v.cfg.minDeposit)}.</p>}
        {mq && !refusal && <p data-testid={`bt-worth-${a}`} className="text-[12px]">You get a stake worth about {U(mq.value)}.</p>}
        {mq && <details className="text-[12px] text-[var(--text-muted)]"><summary className="cursor-pointer">Quote</summary><ul data-testid={`bt-quote-${a}`} className="list-disc pl-5">{bt.mintLines(mq, atoms!).map((l, i) => <li key={i}>{l}</li>)}</ul></details>}
        {refusal && <p data-testid={`bt-refusal-${a}`} className="text-[12px]">{refusal}</p>}
      </div>
      {free.length > 0 && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Withdraw (USDC)
            <input data-testid={`bt-exit-amount-${a}`} className={input} inputMode="decimal" placeholder="Amount in USDC" value={out === MAX ? bt.fmtUnits(free.reduce((n, r) => n + valueOf(r, q.books), 0n), v.decimals) : out} onChange={(e) => setOut(e.target.value)} />
          </label>
          <button data-testid={`bt-exit-max-${a}`} className={btn} onClick={() => setOut(MAX)}>Max</button>
          {exitNote && <p data-testid={`bt-exit-note-${a}`} className="w-full text-[12px]">{exitNote}</p>}
        </div>
      )}
      {stakes.length > 0 && (
        <ul data-testid={`bt-receipts-${a}`} className="mt-3 flex flex-col gap-2 text-[13px]">
          {stakes.map((r) => <Receipt key={r.address.toBase58()} card={card} row={r} s={s} connected={connected} want={sharesFor(out, r.receipt.shares, q.books, dec)} />)}
        </ul>
      )}
      </div>
      </Fold>
    </section>
  );
};

const valueOf = (r: ReceiptRow, b: bt.MintBooks): bigint => (b.seniorShares > 0n ? bt.seniorRedeem(r.receipt.shares, b.seniorShares, b.L.sv) : 0n);

/** one stake: what it is worth, and only the buttons that do something in its state */
const Receipt: FC<{ card: BtCard; row: ReceiptRow; s: BufferTrancheData; connected: boolean; want: bigint | null }> = ({ card, row, s, connected, want }) => {
  const k = row.address.toBase58(), a = card.address.toBase58(), v = card.view!, q = card.quote!, r = row.receipt, off = !connected || s.busy !== null;
  const waiting = r.pending > 0n;
  const left = waiting ? r.unlock - v.now : 0n;
  const ready = waiting && left <= 0n && v.now <= r.unlock + v.cfg.exitWindow, missed = waiting && left <= 0n && !ready;
  const setAside = q.books.seniorShares > 0n ? bt.seniorRedeem(r.pending, q.books.seniorShares, q.books.L.sv) : 0n;
  return (
    <li data-testid={`bt-receipt-${k}`} data-state={waiting ? (ready ? "ready" : missed ? "missed" : "waiting") : "idle"} data-shares={r.shares.toString()} className="flex flex-wrap items-center gap-2">
      <span>Your stake: about {bt.fmtUnits(valueOf(row, q.books), v.decimals)} USDC{waiting ? `. Withdrawing about ${bt.fmtUnits(setAside, v.decimals)}: ${ready ? "ready to complete" : missed ? "its time to finish has passed. Cancel it and request again" : `ready in about ${slotsToText(left)}`}` : ""}</span>
      {!waiting && <button data-testid={`bt-exit-${k}`} className={btn} disabled={off || !want} onClick={() => want && void s.requestExit(card, row, want)}>Request withdrawal</button>}
      {ready && <button data-testid={`bt-complete-${k}`} className={btn} disabled={off} onClick={() => void s.completeExit(card, row)}>Complete withdrawal</button>}
      {waiting && <button data-testid={`bt-cancel-${k}`} className={btn} disabled={off} onClick={() => void s.cancelExit(card, row)}>Cancel</button>}
      <span className="sr-only" data-testid={`bt-receipt-tranche-${k}`}>{a}</span>
    </li>
  );
};

/** the list + status line (separate from the hook so tests can feed it data) */
export const BufferTrancheList: FC<{ data: BufferTrancheData; connected: boolean; nameOf?: NameOf }> = ({ data, connected, nameOf }) => {
  const folds = useFoldMemory();
  const [showOthers, setShowOthers] = useState(false);
  // The typed amounts live here, not in the card: a card whose re-read fails on a busy RPC leaves the list for a moment and comes back,
  // and what the user had typed must survive that (it used to come back empty, with the button off).
  const [typed, setTyped] = useState<Record<string, Draft>>({});
  const drafts: Drafts = {
    get: (a) => typed[a] ?? { dep: "", out: "" },
    set: (a, d) => setTyped((t) => ({ ...t, [a]: { ...(t[a] ?? { dep: "", out: "" }), ...d } })),
  };
  if (data.error && !data.cards) return <div data-testid="bt-unavailable" className={box}>{data.error}</div>;
  if (!data.cards) return <div data-testid="bt-loading" className={box}>Loading buffers…</div>;
  // a read that failed (busy public RPC) is not "another deployment": say so, the hook reads again on its next poll
  const unread = isUnreadCard;
  const market = (c: BtCard) => (c.view && nameOf?.(c.view.cfg.market)) || null;
  const shown = (c: BtCard) => !!(c.view && c.quote) && (!c.closed || c.receipts.length > 0); // one that takes no deposits concerns only who is in it
  const verified = data.cards.filter(shown).sort((x, y) => (market(x) ?? "\uffff").localeCompare(market(y) ?? "\uffff")), pending = data.cards.filter(unread), other = data.cards.filter((c) => !shown(c) && !unread(c)); // not verified (other deployments) or not ours: behind one toggle
  return (
    <div data-testid="bt-panel" className="flex flex-col gap-3">
      {(data.actionError || data.status) && <div data-testid="bt-status" data-kind={data.actionError ? "error" : "ok"} className={`${box} text-[13px]`} role="status">{data.actionError ?? data.status}</div>}
      {data.cards.length === 0 && <p data-testid="bt-empty" className="text-[13px]">No buffer has been created on this deployment yet.</p>}
      {verified.map((c) => <Tranche folds={folds} key={c.address.toBase58()} card={c} s={data} connected={connected} drafts={drafts} only={verified.length === 1} market={market(c)} />)}
      {pending.length > 0 && <p data-testid="bt-unread" className="text-[12px] text-[var(--text-muted)]">{pending.length} {pending.length === 1 ? "buffer" : "buffers"} could not be read just now (the network is busy). {pending.length === 1 ? "It loads" : "They load"} again on their own.</p>}
      {other.length > 0 && (
        <div data-testid="bt-others">
          <button data-testid="bt-others-toggle" aria-expanded={showOthers} className={btn} onClick={() => setShowOthers((v) => !v)}>
            {showOthers ? "Hide" : "Show"} {other.length} other {other.length === 1 ? "buffer" : "buffers"}
          </button>
          {showOthers && <div className="mt-3 flex flex-col gap-3">{other.map((c) => <Tranche folds={folds} key={c.address.toBase58()} card={c} s={data} connected={connected} drafts={drafts} />)}</div>}
        </div>
      )}
    </div>
  );
};

export const BufferTranchePanel: FC<{ ctx: AddonsContext; nameOf?: NameOf }> = ({ ctx, nameOf }) => {
  const wallet = useWalletCompat();
  const data = useBufferTranches(ctx, wallet.publicKey);
  // keyed by wallet: what was typed under one wallet is never carried to another
  return <BufferTrancheList key={wallet.publicKey?.toBase58() ?? "none"} data={data} connected={!!wallet.publicKey} nameOf={nameOf} />;
};
