"use client";

/**
 * Launch a market on a token: pick it, look at what is offered, press once. Everything the program fixes for such a market (margins, fee, price limits) is stated, not asked; the
 * creator chooses the spread, the liquidity and the loss buffer. One list shows the steps, what each costs before the press, and where the launch is after it.
 */
import { FC, useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import Link from "next/link";
import { LaunchDone, type Launched } from "./LaunchDone";
import { LEVERAGE_CHOICES } from "@/lib/engine/addons/token-launch/explain";
import { CreateStart, type LatestLaunch } from "./CreateStart";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useTokenLaunch } from "@/hooks/lean/addons/useTokenLaunch";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { choiceProblems, DEFAULT_BUFFER, offeredLiquidity, SPREAD, TOKEN_LAUNCH_SOL, type TokenChoices, type TokenStage } from "@/lib/engine/addons/token-launch";
import { WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { readSplits, type FeesTo } from "@/lib/engine/addons/launcher/earnings";
import { FeeChoice } from "./FeeChoice";
import { rememberFeesTo } from "@/lib/engine/addons/launcher/reinvest";
import { box, LaunchRisk, LaunchSettings } from "./LaunchSettings";
import { BusyButton } from "@/components/lean/app/kit";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { flagWords, needsMintCheck, PUSHERS, QUORUM, type TokenResult } from "@/lib/feeds/client";
import { MintChip, TokenFactsLine, TokenIcon, TokenPicker } from "./TokenPicker";

const usdc = (a: bigint) => Number(formatUnits(a, 6, 2)).toLocaleString("en-US");
const sol = (lamports: number) => `${(lamports / 1e9).toFixed(3)} SOL`;
const amount = (a: bigint) => formatUnits(a, 6, 6);

type StepKey = Exclude<TokenStage, "check" | "ready">;
const ORDER: StepKey[] = ["feed", "market", "price", "open"];
/** seconds since a launch started running: a wait with a clock on it is not taken for a stuck page */
function useElapsed(on: boolean): number {
  const [s, setS] = useState(0);
  useEffect(() => {
    if (!on) { setS(0); return; }
    const from = Date.now(), t = setInterval(() => setS(Math.floor((Date.now() - from) / 1000)), 1_000);
    return () => clearInterval(t);
  }, [on]);
  return s;
}

/** every wallet prompt of a launch, in order, and why it is there */
const Approvals: FC<{ newFeed: boolean; together: boolean; rent: string; symbol: string }> = ({ newFeed, together, rent, symbol }) => (
  <ol data-testid="launch-why" className="list-decimal space-y-1 pl-4 text-[12px] text-[var(--text-secondary)]">
    {newFeed ? <li><span className="text-[var(--text)]">Pay for {symbol}&apos;s price feed</span> ({rent}, once per token). The price servers start only when it is paid, and the rest needs their price.</li> : null}
    {together ? <li><span className="text-[var(--text)]">Open the market</span>: one approval signs four transactions (make its accounts; create it with your loss buffer in it; set its price; add your liquidity).</li>
      : <><li>Make the market&apos;s accounts.</li><li>Create the market, with your loss buffer in it.</li><li>Set its price.</li><li>Add your liquidity and open. Your wallet signs one at a time, so it asks for each.</li></>}
  </ol>
);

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
  /** the newest markets, newest first, for the start page */ latest?: LatestLaunch[];
}

export const LaunchTokenPanel: FC<LaunchTokenPanelProps> = ({ ctx, usdcBalance, faucet, mint, marketsOn, unopened = [], onOpened, latest = [] }) => {
  const wallet = useWalletCompat();
  const [token, setToken] = useState<TokenResult | null>(null);
  // the address bar says which token is on the page, so that the browser's Back button leaves the token and not the site
  const [left, setLeft] = useState<string | null>(null), pushed = useRef(false), running = useRef(false);
  const pick = (t: TokenResult) => {
    setToken(t); setLeft(null);
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mint") !== t.mint) { window.history.pushState(null, "", `?mint=${t.mint}`); pushed.current = true; }
  };
  const T = useTokenLaunch(ctx, token, onOpened), terms = T.offer?.terms ?? null;
  running.current = T.busy;
  const reset = T.reset;
  useEffect(() => {
    const back = () => {
      if (new URLSearchParams(window.location.search).get("mint")) { setLeft(null); return; } // Forward to a token again
      pushed.current = false; // that history entry is used up, whatever is on screen
      if (running.current) return; // a launch in flight stays on screen
      setLeft(token?.mint ?? null); setToken(null); setSent(null); reset();
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [token?.mint, reset]);
  /** back to the start page: one step back when that is where the visitor came from, else the address is just cleared */
  const leave = () => {
    setLeft(token?.mint ?? mint ?? null); setToken(null); setSent(null); T.reset();
    if (typeof window === "undefined") return;
    if (pushed.current) { pushed.current = false; window.history.back(); } else window.history.replaceState(null, "", window.location.pathname);
  };
  const [lpTyped, setLp] = useState<string | null>(null), lp = lpTyped ?? amount(offeredLiquidity(token?.liquidityUsd ?? null)), [buf, setBuf] = useState(amount(DEFAULT_BUFFER)), [spread, setSpread] = useState<number | null>(null), [ticked, setTicked] = useState(false);
  const [maxLev, setMaxLev] = useState<bigint | undefined>(undefined);
  // where the creator's share of the fees goes: a choice only where this deployment has a second launcher config for it
  const [feesTo, setFeesTo] = useState<FeesTo>("wallet");
  const splits = useSWR(ctx.dep?.launcher ? ["fee-split", String(ctx.dep.launcher.cfg), String(ctx.dep.launcher.cfgBuffer)] : null, () => readSplits(ctx), { revalidateOnFocus: false }).data ?? null;
  const splitFor = (to?: FeesTo) => (to === "buffer" ? splits?.buffer : splits?.wallet) ?? null, split = splitFor(feesTo), canChoose = !!splits?.buffer;
  useEffect(() => { setSpread(null); setMaxLev(undefined); setTicked(false); setFeesTo("wallet"); }, [token?.mint]);
  const spreadBps = spread ?? terms?.spreadBps ?? Number(SPREAD.min);
  const choices: TokenChoices = { spreadBps: BigInt(spreadBps), lpAmount: parseUnits(lp, 6) ?? 0n, bufAmount: parseUnits(buf, 6) ?? 0n, ...(maxLev === undefined ? {} : { maxLevX100: maxLev }), ...(canChoose ? { feesTo } : {}) };
  const problems = choiceProblems(choices, wallet.publicKey ? usdcBalance : undefined), short = wallet.publicKey && usdcBalance !== undefined && usdcBalance !== null && usdcBalance < choices.lpAmount + choices.bufAmount;
  const flags = terms?.flags ?? token?.check.flags ?? [], mustTick = needsMintCheck(flags);
  const [sent, setSent] = useState<Launched | null>(null), [finishing, setFinishing] = useState(false);
  /** a press: what goes out is kept for the page that follows it */
  const press = (c: TokenChoices, of: { mint: string; symbol: string; resume?: string }, exact = true) => {
    const picked = token?.mint === of.mint ? token : null;
    setSent({ mint: of.mint, symbol: of.symbol, token: picked, choices: c, exact, oiCapUsd: picked ? terms?.oiCapUsd ?? null : null });
    setFinishing(!!of.resume);
    // "another": the page says beside the button that there is one that is not open, and what a second one costs
    void T.launch(c, { ...of, another: !of.resume && openAlready });
  };
  useEffect(() => { if (T.opened && sent?.exact && sent.choices.feesTo) rememberFeesTo(T.opened, sent.choices.feesTo); }, [T.opened, sent]);
  const symbol = token?.symbol || "this token", there = token && marketsOn ? marketsOn(token.mint) : [];
  // the ones this browser started, then those the chain shows; the same market once
  const half = [...T.unfinished, ...unopened.filter((u) => !T.unfinished.some((x) => x.record === u.record) && u.market !== T.opened).map((u) => ({ ...u, unsure: false, chose: null, buffered: true }))];
  /** never more than the wallet has: there is no box for it here */
  const atMost = (lpAmount: bigint, besides: bigint): bigint => (wallet.publicKey && usdcBalance != null && usdcBalance > besides && usdcBalance - besides < lpAmount ? usdcBalance - besides : lpAmount);
  // what "Finish launch" sends: the creator's own numbers, with less liquidity when the wallet has less by now; where this browser does not have them, the widest spread and the lowest leverage cap, which protect the liquidity most
  const toFinish = (u: { chose?: TokenChoices | null; buffered?: boolean }): TokenChoices => u.chose ? { ...u.chose, lpAmount: atMost(u.chose.lpAmount, u.buffered ? 0n : u.chose.bufAmount) } : { ...choices, lpAmount: atMost(choices.lpAmount, u.buffered ? 0n : choices.bufAmount), spreadBps: BigInt(WILD_SPREAD_BPS), maxLevX100: choices.maxLevX100 ?? LEVERAGE_CHOICES[0]! };
  const leverageWords = (x?: bigint) => x === undefined ? "leverage automatic" : `leverage never above ${Number(x) / 100}×`;
  const openAlready = !!token && half.some((u) => u.mint === token.mint);
  const newFeed = terms?.status === "unfunded", together = !!wallet.signAllTransactions, approvals = (newFeed ? 1 : 0) + (together ? 1 : 4);
  const canLaunch = !!wallet.publicKey && !!token && T.offer?.phase === "ready" && problems.length === 0 && (!mustTick || ticked) && !T.busy;

  /** why the button is off, in words. The tick is at the top of the page, so it is named here too */
  const reasons = wallet.publicKey && mustTick && !ticked ? [...problems, "Tick the token address check above before launching."] : problems;

  const elapsed = useElapsed(T.busy);
  const note = !T.busy ? null
    : T.stage === "feed" ? (T.feed ? `${Math.min(T.feed.reported, PUSHERS)} of ${PUSHERS} price servers have reported; ${QUORUM} must agree. Each needs at least 10 seconds of readings of the token's pools, so this can take up to a minute.` : T.status ?? "Asking for the price feed…")
    : T.status ?? "Approve in your wallet.";
  const steps: Step[] = [
    { key: "feed", text: `Price feed for ${symbol}`, cost: !terms ? "–" : newFeed ? sol(terms.lamports) : "running already", note: "Three servers read the token's own pools. Paid once per token." },
    { key: "market", text: "Create the market and its loss buffer", cost: `${usdc(choices.bufAmount)} USDC and about ${sol(TOKEN_LAUNCH_SOL * 0.7)}` },
    { key: "price", text: "Set its price", cost: "only its fee" },
    { key: "open", text: "Add your liquidity and open", cost: `${usdc(choices.lpAmount)} USDC` },
  ];

  if (T.opened && sent) return <LaunchDone ctx={ctx} market={T.opened} creator={wallet.publicKey ?? null} launched={sent} split={splitFor(sent.choices.feesTo)} onAgain={leave} />;

  return (
    <div data-testid="launch-panel" className="flex flex-col gap-4">
      {!T.busy && half.map((u) => (
        <section key={u.record} data-testid={`launch-unfinished-${u.record}`} className="flex flex-wrap items-center justify-between gap-3 border border-[var(--warning)]/40 bg-[var(--warning)]/[0.05] px-4 py-3">
          <p className="text-[13px] text-[var(--text)]">Your {u.symbol} market is not open yet. <span className="text-[var(--text-secondary)]">{u.unsure ? "It is not known yet whether it reached the network. That is settled within five minutes, and then you can go on here. You can also forget it: if it did arrive, its market ends by itself, and only the rent of its accounts is spent, none of your USDC." : `Finishing puts in ${usdc(toFinish(u).lpAmount)} USDC of liquidity${u.buffered ? "" : ` and ${usdc(toFinish(u).bufAmount)} USDC as the loss buffer`}, with a spread of ${Number(toFinish(u).spreadBps) / 100}% and ${leverageWords(toFinish(u).maxLevX100)}.${u.chose?.feesTo === "buffer" ? " Your share of the fees goes to its loss buffer." : ""}${!u.chose ? " This browser does not have your choices, so these are the cautious ones." : toFinish(u).lpAmount < u.chose.lpAmount ? ` You chose ${usdc(u.chose.lpAmount)} USDC, but your wallet has less now.` : ""}`}</span></p>
          <Button size="sm" variant="primary" data-testid="launch-finish" disabled={!wallet.publicKey} onClick={() => press(toFinish(u), { mint: u.mint, symbol: u.symbol, resume: u.record }, !!u.chose)}>Finish launch</Button>
          {u.unsure && <Button size="sm" variant="secondary" data-testid="launch-forget" onClick={() => T.forget(u.record)}>Forget it</Button>}
        </section>
      ))}

      {!token ? (T.busy ? null : <TokenPicker onPick={pick} initial={mint && mint !== left ? mint : undefined} />) : (
        <section data-testid="launch-token" className={box}>
          <div className="flex items-start gap-x-4">
            <TokenIcon token={token} size={48} />
            <div className="min-w-0 flex-1"><h2 className="truncate text-[20px] font-semibold leading-7 text-[var(--text)]">{token.symbol} <span className="text-[13px] font-normal text-[var(--text-secondary)]">{token.name}</span></h2></div>
            {!T.busy && <Button variant="secondary" className="shrink-0" aria-label="Choose another token" data-testid="launch-change" onClick={leave}>Change</Button>}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 pl-16 -mb-2 sm:-mt-5 text-[var(--text-secondary)]"><MintChip mint={token.mint} /><details className="text-[12px] open:basis-full"><summary className="inline-flex min-h-10 cursor-pointer select-none items-center underline decoration-[var(--border-hover)] underline-offset-4">Facts</summary><TokenFactsLine token={token} /></details></div>
          {T.offer?.phase === "asking" && <p data-testid="launch-asking" role="status" className="mt-2 text-[13px] text-[var(--text-secondary)]">Checking the token's pools…</p>}
          {T.offer?.phase === "refused" && <div data-testid="launch-refused" role="alert" className="mt-2 text-[14px] text-[var(--warning)]">{T.offer.reasons.map((r) => <p key={r}>{r}</p>)}</div>}
          {T.offer?.phase === "failed" && <p data-testid="launch-offer-failed" role="alert" className="mt-2 text-[13px] text-[var(--warning)]">{T.offer.problem} <button type="button" className="min-h-10 underline" onClick={T.askAgain}>Try again</button></p>}
          {there.length > 0 && !T.busy && <p data-testid="launch-exists" className="mt-2 text-[13px] text-[var(--text)]">There is a {token.symbol} market already: <Link className="underline" href={`/trade/${there[0].address}`}>trade {there[0].name}</Link>. You can still launch your own.</p>}
          {mustTick && T.offer?.phase === "ready" && (
            <label className="mt-2 flex min-h-10 items-start gap-2 text-[13px]"><input data-testid="launch-mint-tick" type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              <span>This token is {flagWords(flags).join(", ")}. I checked that this is the one I mean: <span className="break-all">{token.mint}</span></span></label>
          )}
        </section>
      )}
      {!token && T.busy && <section className={box}><p data-testid="launch-finishing" className="text-[14px] text-[var(--text)]">Finishing your {sent?.symbol} market.</p></section>}

      {!token && !T.busy && <CreateStart onPick={pick} hasMarket={(x) => !!marketsOn?.(x).length} latest={latest} />}

      {token && T.offer?.phase !== "refused" && (
        <>
          <LaunchSettings terms={terms} depthUsd={token.liquidityUsd} lp={lp} setLp={setLp} buf={buf} setBuf={setBuf} spreadBps={spreadBps} setSpread={setSpread} maxLevX100={maxLev} setMaxLev={setMaxLev} split={split} busy={T.busy}
            rewards={canChoose ? <FeeChoice value={feesTo} onChange={setFeesTo} wallet={splits!.wallet} buffer={splits!.buffer!} disabled={T.busy} /> : undefined} />

          <section className={`${box} grid gap-x-8 gap-y-4 lg:grid-cols-[1fr_360px]`}>
            {T.busy ? <Steps steps={steps} at={T.stage} note={note} /> : <LaunchRisk wild={!!terms && terms.spreadBps >= WILD_SPREAD_BPS} />}
            <div className="flex flex-col gap-3">
              <p data-testid="launch-pay" className="flex items-baseline justify-between gap-3 text-[13px] text-[var(--text-secondary)]">You pay <span className="text-right text-[16px] font-semibold tabular-nums text-[var(--text)]">{usdc(choices.lpAmount + choices.bufAmount)} USDC <span className="text-[13px] font-normal text-[var(--text-secondary)]">+ {terms ? sol(TOKEN_LAUNCH_SOL + (terms.status === "unfunded" ? terms.lamports : 0)) : "…"}</span></span></p>
              {T.busy ? <p data-testid="launch-elapsed" className="text-[13px] tabular-nums text-[var(--text-secondary)]">Working: {elapsed} s. {!finishing && (T.stage === "check" || T.stage === "feed") ? "If the page closes, press Launch again: a price feed that is paid for is not paid again." : "If the page closes, come back and press Finish launch. Do not start a second one."}</p> : null}
              {!T.busy && T.offer?.phase === "ready" && reasons.length > 0 && <ul data-testid="launch-problems" className="space-y-1 text-[13px] text-[var(--warning)]">{reasons.map((p) => <li key={p}>{p}</li>)}</ul>}
              {!T.busy && openAlready && <p data-testid="launch-second" className="text-[13px] text-[var(--warning)]">You have a {token.symbol} market that is not open yet. Finish launch (above) continues it. Launching here makes a second market and pays again.</p>}
              {!T.busy && short ? faucet : null}
              {!wallet.publicKey ? <div className="[&_button]:min-h-12 [&_button]:w-full"><ConnectButton /></div>
                : <BusyButton data-testid="launch-submit" size="lg" fullWidth clip variant="primary" disabled={!canLaunch} busy={T.busy} busyText="Launching" onClick={() => token && press(choices, { mint: token.mint, symbol: token.symbol })}>Launch {token.symbol}</BusyButton>}
              {!T.busy && (
                <details data-testid="launch-prompts" className="text-[13px] text-[var(--text-secondary)]">
                  <summary className="flex min-h-10 cursor-pointer select-none items-center justify-center underline decoration-[var(--border-hover)] underline-offset-4"><span data-testid="launch-approvals">{approvals} wallet approval{approvals === 1 ? "" : "s"}</span></summary>
                  <Approvals newFeed={newFeed} together={together} rent={terms?.status === "unfunded" ? sol(terms.lamports) : ""} symbol={token.symbol} />
                  <Steps steps={steps} at={null} note={note} />
                </details>
              )}
              {T.error && <p data-testid="launch-error" data-paused={T.paused} role="alert" className={`break-words text-[13px] ${T.paused ? "text-[var(--warning)]" : "text-[var(--short)]"}`}>{T.error}</p>}
            </div>
          </section>
        </>
      )}
      {!token && T.error && <p data-testid="launch-error" role="alert" className="text-[13px] text-[var(--warning)]">{T.error}</p>}
      {!token && T.busy && <section className={box}><Steps steps={steps.map((s) => ({ ...s, text: s.key === "feed" ? "Price feed" : s.text }))} at={T.stage} note={note} /><p data-testid="launch-elapsed" className="mt-2 text-[12px] tabular-nums text-[var(--text-secondary)]">Working: {elapsed} s.</p></section>}
    </div>
  );
};
