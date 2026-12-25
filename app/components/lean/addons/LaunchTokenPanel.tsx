"use client";

/**
 * Launch a market on a token: pick it, look at what is offered, press once. Everything the program fixes for such a market (margins, fee, price limits) is stated, not asked; the
 * creator chooses the spread, the liquidity and the loss buffer. One list shows the steps, what each costs before the press, and where the launch is after it.
 */
import { FC, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useTokenLaunch } from "@/hooks/lean/addons/useTokenLaunch";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { PublicKey } from "@solana/web3.js";
import { defaultDials } from "@/lib/engine/addons/views/enable";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { CAP_SHARE_BPS, choiceProblems, DEFAULT_BUFFER, DEFAULT_LIQUIDITY, SPREAD, TOKEN_TERMS, TOKEN_LAUNCH_SOL, type TokenChoices, type TokenStage } from "@/lib/engine/addons/token-launch";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { flagWords, needsMintCheck, PUSHERS, QUORUM, type TokenResult } from "@/lib/feeds/client";
import { MintChip, TokenFactsLine, TokenIcon, TokenPicker } from "./TokenPicker";

const box = "rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] p-4 sm:p-5";
const input = "mt-1 min-h-11 w-full rounded-[2px] border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-right text-[14px] tabular-nums text-[var(--text)] focus:border-[var(--accent)]/50 focus:outline-none";
const cap = "text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--text-secondary)]";
const dollars = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
const usdc = (a: bigint) => Number(formatUnits(a, 6, 2)).toLocaleString("en-US");
const sol = (lamports: number) => `${(lamports / 1e9).toFixed(3)} SOL`;
const amount = (a: bigint) => formatUnits(a, 6, 6);

const Fact: FC<{ k: string; testid?: string; tip?: string; children: ReactNode }> = ({ k, testid, tip, children }) => (
  <div data-testid={testid} title={tip} className="min-w-0"><dt className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">{k}</dt><dd className="mt-0.5 truncate text-[14px] tabular-nums text-[var(--text)]">{children}</dd></div>
);

type StepKey = Exclude<TokenStage, "check" | "ready">;
const ORDER: StepKey[] = ["feed", "market", "price", "open"];
interface Step { key: StepKey; text: string; cost: ReactNode; note?: string }
/** the four steps with their costs; during a launch also where it is */
const Steps: FC<{ steps: Step[]; at: TokenStage | null; note: string | null }> = ({ steps, at, note }) => {
  const now = at === null || at === "check" ? -1 : at === "ready" ? steps.length : ORDER.indexOf(at);
  return (
    <ol data-testid="launch-steps" data-stage={at ?? "idle"} className="divide-y divide-[var(--border-subtle)]" aria-live="polite">
      {steps.map((s, i) => {
        const state = i < now ? "done" : i === now ? "now" : "todo";
        return (
          <li key={s.key} data-testid={`launch-step-${s.key}`} data-state={state} className="flex items-start gap-3 py-2.5">
            <span aria-hidden="true" className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center border text-[10px] tabular-nums ${state === "done" ? "border-[var(--long)]/40 text-[var(--long)]" : state === "now" ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--text-dim)]"}`}>{state === "done" ? "✓" : i + 1}</span>
            <span className="min-w-0 flex-1 text-[13px]">
              <span className={state === "now" ? "font-medium text-[var(--text)]" : "text-[var(--text)]"}>{s.text}</span>
              {(state === "now" && note) || s.note ? <span data-testid={state === "now" ? "launch-now" : undefined} className="mt-0.5 block text-[12px] text-[var(--text-secondary)]">{state === "now" && note ? note : s.note}</span> : null}
            </span>
            <span className="shrink-0 text-right text-[12px] tabular-nums text-[var(--text-secondary)]">{s.cost}</span>
          </li>
        );
      })}
    </ol>
  );
};

export interface LaunchTokenPanelProps {
  ctx: AddonsContext;
  /** the wallet's USDC; undefined = not known here */ usdcBalance?: bigint | null;
  faucet?: ReactNode;
  /** a mint from the address bar */ mint?: string | null;
  /** markets that trade on this token already, busiest first */ marketsOn?: (mint: string) => { address: string; name: string }[];
  /** markets of this wallet that have their price and were never opened (also from another device) */ unopened?: { record: string; market: string; mint: string; symbol: string }[];
  onOpened?: () => void;
}

/** what every new market on a token starts with (the launch sends the same dials) */
const DIALS = defaultDials(TOKEN_TERMS, PublicKey.default);

export const LaunchTokenPanel: FC<LaunchTokenPanelProps> = ({ ctx, usdcBalance, faucet, mint, marketsOn, unopened = [], onOpened }) => {
  const wallet = useWalletCompat();
  const [token, setToken] = useState<TokenResult | null>(null);
  const T = useTokenLaunch(ctx, token, onOpened), terms = T.offer?.terms ?? null;
  const [lp, setLp] = useState(amount(DEFAULT_LIQUIDITY)), [buf, setBuf] = useState(amount(DEFAULT_BUFFER)), [spread, setSpread] = useState<number | null>(null), [ticked, setTicked] = useState(false);
  useEffect(() => { setSpread(null); setTicked(false); }, [token?.mint]);
  const spreadBps = spread ?? terms?.spreadBps ?? Number(SPREAD.min);
  const choices: TokenChoices = { spreadBps: BigInt(spreadBps), lpAmount: parseUnits(lp, 6) ?? 0n, bufAmount: parseUnits(buf, 6) ?? 0n };
  const problems = choiceProblems(choices, wallet.publicKey ? usdcBalance : undefined), short = wallet.publicKey && usdcBalance !== undefined && usdcBalance !== null && usdcBalance < choices.lpAmount + choices.bufAmount;
  const flags = terms?.flags ?? token?.check.flags ?? [], mustTick = needsMintCheck(flags);
  const symbol = token?.symbol || "this token", there = token && marketsOn ? marketsOn(token.mint) : [];
  // the ones this browser started, then those the chain shows; the same market once
  const half = [...T.unfinished, ...unopened.filter((u) => !T.unfinished.some((x) => x.record === u.record) && u.market !== T.opened).map((u) => ({ ...u, unsure: false, chose: null, buffered: true }))];
  // what "Finish launch" sends: the creator's own numbers; where this browser does not have them, the widest spread, which protects the liquidity most
  const toFinish = (u: { chose?: TokenChoices | null }): TokenChoices => u.chose ?? { ...choices, spreadBps: SPREAD.max };
  const newFeed = terms?.status === "unfunded", together = !!wallet.signAllTransactions, approvals = (newFeed ? 1 : 0) + (together ? 1 : 3);
  const canLaunch = !!wallet.publicKey && !!token && T.offer?.phase === "ready" && problems.length === 0 && (!mustTick || ticked) && !T.busy;

  const note = !T.busy ? null
    : T.stage === "feed" ? (T.feed ? `${Math.min(T.feed.reported, PUSHERS)} of ${PUSHERS} price servers have reported; ${QUORUM} must agree. About half a minute.` : T.status ?? "Asking for the price feed…")
    : T.status ?? "Approve in your wallet.";
  const steps: Step[] = [
    { key: "feed", text: `Price feed for ${symbol}`, cost: !terms ? "–" : newFeed ? sol(terms.lamports) : "running already", note: "Three servers read the token's own pools. Paid once per token." },
    { key: "market", text: "Create the market", cost: `about ${sol(TOKEN_LAUNCH_SOL * 0.7)}` },
    { key: "price", text: "Set its price and the loss buffer", cost: `${usdc(choices.bufAmount)} USDC` },
    { key: "open", text: "Add your liquidity and open", cost: `${usdc(choices.lpAmount)} USDC` },
  ];

  if (T.opened) return (
    <div data-testid="launch-done" data-market={T.opened} className={`${box} flex flex-col items-start gap-3`}>
      <h2 className="text-[20px] font-medium text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>Your market is open</h2>
      <p className="text-[13px] text-[var(--text-secondary)]">Anyone can trade it now. You earn from the spread and the fees, and your liquidity takes the other side of every trade.</p>
      <div className="flex flex-wrap gap-2">
        <ButtonLink href={`/trade/${T.opened}`} variant="primary"><span data-testid="launch-trade">Trade it</span></ButtonLink>
        <ButtonLink href="/my-markets" variant="secondary">My markets</ButtonLink>
        <Button variant="secondary" data-testid="launch-again" onClick={() => { T.reset(); setToken(null); }}>Launch another</Button>
      </div>
    </div>
  );

  return (
    <div data-testid="launch-panel" className="flex flex-col gap-4">
      {!T.busy && half.slice(0, 3).map((u) => (
        <section key={u.record} data-testid={`launch-unfinished-${u.record}`} className="flex flex-wrap items-center justify-between gap-3 border border-[var(--warning)]/40 bg-[var(--warning)]/[0.05] px-4 py-3">
          <p className="text-[13px] text-[var(--text)]">Your {u.symbol} market is not open yet. <span className="text-[var(--text-secondary)]">{u.unsure ? "It is not known yet whether it reached the network." : `Finishing puts in ${usdc(toFinish(u).lpAmount)} USDC of liquidity${u.buffered ? "" : ` and ${usdc(toFinish(u).bufAmount)} USDC as the loss buffer`}, with a spread of ${Number(toFinish(u).spreadBps) / 100}%.`}</span></p>
          <Button size="sm" variant="primary" data-testid="launch-finish" disabled={!wallet.publicKey} onClick={() => void T.launch(toFinish(u), { mint: u.mint, symbol: u.symbol, resume: u.record })}>Finish launch</Button>
        </section>
      ))}

      <section className={box}>
        <h2 className={cap}>Token</h2>
        {!token ? <div className="mt-3"><TokenPicker onPick={setToken} initial={mint ?? undefined} /></div> : (
          <div data-testid="launch-token" className="mt-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <TokenIcon token={token} size={36} />
              <div className="min-w-0"><p className="truncate text-[16px] font-medium text-[var(--text)]">{token.symbol} <span className="text-[13px] font-normal text-[var(--text-secondary)]">{token.name}</span></p><MintChip mint={token.mint} /></div>
              {!T.busy && <Button size="sm" variant="secondary" className="ml-auto" data-testid="launch-change" onClick={() => { setToken(null); T.reset(); }}>Change</Button>}
            </div>
            <TokenFactsLine token={token} className="mt-2" />
            {T.offer?.phase === "asking" && <p data-testid="launch-asking" role="status" className="mt-3 text-[12px] text-[var(--text-secondary)]">Checking the token's pools…</p>}
            {T.offer?.phase === "refused" && <div data-testid="launch-refused" role="alert" className="mt-3 text-[13px] text-[var(--warning)]">{T.offer.reasons.map((r) => <p key={r}>{r}</p>)}</div>}
            {T.offer?.phase === "failed" && <p data-testid="launch-offer-failed" role="alert" className="mt-3 text-[13px] text-[var(--warning)]">{T.offer.problem} <button type="button" className="underline" onClick={T.askAgain}>Try again</button></p>}
            {there.length > 0 && !T.busy && <p data-testid="launch-exists" className="mt-3 text-[13px] text-[var(--text)]">There is a {token.symbol} market already: <Link className="underline" href={`/trade/${there[0].address}`}>trade {there[0].name}</Link>. You can still launch your own.</p>}
            {mustTick && T.offer?.phase === "ready" && (
              <label className="mt-3 flex items-start gap-2 text-[13px]"><input data-testid="launch-mint-tick" type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
                <span>This token is {flagWords(flags).join(", ")}. I checked that this is the one I mean: <span className="break-all">{token.mint}</span></span></label>
            )}
          </div>
        )}
      </section>

      {token && T.offer?.phase !== "refused" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className={box}>
            <h2 className={cap}>Market</h2>
            <dl data-testid="launch-terms" className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Fact k="Size limit" testid="launch-cap" tip="Most positions on each side: a fifth of the liquidity you put in, and never more than the token's own pools can carry.">{terms ? `${dollars(Math.min((terms.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000, Number(poolRoom(choices.lpAmount)) / 1e6))} a side` : "…"}</Fact>
              <Fact k="Leverage" testid="launch-leverage" tip={`It rises to ${Number(DIALS.lev[2]) / 100}× as the market's liquidity grows`}>{Number(DIALS.lLaunch) / 100}× at first</Fact>
              <Fact k="Trading fee" tip="Fixed at launch">{Number(TOKEN_TERMS.tradeFeeBps) / 100}%</Fact>
            </dl>
            <div className="mt-4 grid gap-3 text-[12px] text-[var(--text-secondary)] sm:grid-cols-3">
              <label>Spread (%)
                <select data-testid="launch-spread" className={input} value={spreadBps} disabled={T.busy} onChange={(e) => setSpread(Number(e.target.value))}>
                  {[100, 150, 200, 250, 300].map((b) => <option key={b} value={b}>{(b / 100).toFixed(1)}</option>)}
                </select>
              </label>
              <label>Liquidity (USDC)<input data-testid="launch-lp" className={input} inputMode="decimal" autoComplete="off" value={lp} disabled={T.busy} onChange={(e) => setLp(e.target.value)} /></label>
              <label>Loss buffer (USDC)<input data-testid="launch-buffer" className={input} inputMode="decimal" autoComplete="off" value={buf} disabled={T.busy} onChange={(e) => setBuf(e.target.value)} /></label>
            </div>
            <details data-testid="launch-know" className="mt-4 text-[12px] text-[var(--text-secondary)]">
              <summary className="cursor-pointer select-none text-[var(--text)]">What you put in, and what can happen to it</summary>
              <ul className="mt-2 list-disc space-y-1.5 pl-4">
                <li>Liquidity is the other side of every trade. It earns the spread and fees, and loses when traders win. {beforeDepositLine}</li>
                <li>Small tokens are risky for liquidity. In our tests someone who could move the token&apos;s price emptied a pool in under an hour. Put in only what you can lose.</li>
                <li>To limit that, each side can hold positions worth a fifth of your liquidity, and less after a loss. When a fifth of it is lost in a short time, winning positions may be closed at the next price.</li>
                <li>The loss buffer pays when a trader owes more than they have. If it runs out, the market closes and everyone is settled. You can ask for it back; that takes a waiting time.</li>
                <li>The spread protects your liquidity from people who watch the token's pools. That is why it cannot be under {Number(SPREAD.min) / 100}%.</li>
                <li>The market's price moves at most 10% a minute. When the token moves faster, new positions wait until the price has caught up. After a very large move a big position may have to be closed in parts.</li>
              </ul>
            </details>
          </section>

          <section className={`${box} flex flex-col gap-3`}>
            <div className="flex items-baseline justify-between gap-3"><h2 className={cap}>Launch</h2><span data-testid="launch-approvals" className="text-[12px] text-[var(--text-secondary)]">{approvals} wallet approval{approvals === 1 ? "" : "s"}</span></div>
            <Steps steps={steps} at={T.busy ? T.stage : null} note={note} />
            {!T.busy && T.offer?.phase === "ready" && problems.length > 0 && <ul data-testid="launch-problems" className="space-y-1 text-[12px] text-[var(--warning)]">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
            {!T.busy && short ? faucet : null}
            {!wallet.publicKey ? <div className="[&_button]:w-full"><ConnectButton /></div>
              : <Button data-testid="launch-submit" size="lg" fullWidth variant="primary" disabled={!canLaunch} loading={T.busy} onClick={() => token && void T.launch(choices, { mint: token.mint, symbol: token.symbol })}>Launch {token.symbol} market</Button>}
            {T.error && <p data-testid="launch-error" data-paused={T.paused} role="alert" className={`break-words text-[13px] ${T.paused ? "text-[var(--warning)]" : "text-[var(--short)]"}`}>{T.error}</p>}
            <p data-testid="launch-testnet" className="text-[12px] text-[var(--text-dim)]">This is Solana devnet. The prices are real, the money is test money.</p>
          </section>
        </div>
      )}
      {!token && T.error && <p data-testid="launch-error" role="alert" className="text-[13px] text-[var(--warning)]">{T.error}</p>}
      {!token && T.busy && <section className={box}><Steps steps={steps.map((s) => ({ ...s, text: s.key === "feed" ? "Price feed" : s.text }))} at={T.stage} note={note} /></section>}
    </div>
  );
};
