"use client";

/**
 * Launch a market on a token: pick it, put an amount in the vault, press once. On the page before the press: that one choice, what can be lost, what it costs in all, and why the button is off.
 * Everything else (the other settings, the steps and their costs, the token's facts, the risks) is behind one "Details".
 */
import { FC, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import Link from "next/link";
import { LaunchDone, type Launched } from "./LaunchDone";
import { LEVERAGE_CHOICES } from "@/lib/engine/addons/token-launch/explain";
import { CreateStart, type LatestLaunch } from "./CreateStart";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { Button, Card, Fact, Facts, Help, Notice } from "@/components/lean/kit";
import { LOCK_PLAIN, LOCK_RULE, NO_END, START_RULE, START_STAYS } from "@/lib/engine/addons/views/start-money";
import { useProgramRules } from "@/hooks/lean/addons/useProgramRules";
import { RULE_CHANGED, RULE_UNREAD } from "@/lib/engine/addons/views/programs-now";
import { HELD_RULE, STAKE_RULE } from "@/lib/engine/addons/views/opening-stake";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useOfWallet } from "@/hooks/lean/useOfWallet";
import { useTokenLaunch } from "@/hooks/lean/addons/useTokenLaunch";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { choiceProblems, DEFAULT_BUFFER, MIN_LAUNCH_LIQUIDITY, offeredLiquidity, SPREAD, launchSol, rentPerByte, solUp as sol, numbersOf, type TokenChoices, type TokenLaunchStage, type TokenStage } from "@/lib/engine/addons/token-launch";
import { LOCK_UNSEEN, FINISH_AGAIN, OPEN_ELSEWHERE, OPEN_UNTOLD, inLock, unpricedEnd } from "@/lib/engine/addons/token-launch/flow";
import { namedPools } from "@/lib/feeds/by-name";
import { WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { readSplit } from "@/lib/engine/addons/launcher/earnings";
import { LaunchSettings, EXAMPLE_OPEN, cents, dollars } from "./LaunchSettings";
import { openMoney } from "@/lib/engine/addons/token-launch/explain";
import { SOL_FLOOR_LAMPORTS } from "@/lib/sol-floor";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { searchTokens, flagWords, needsMintCheck, PUSHERS, QUORUM, type TokenResult } from "@/lib/feeds/client";
import { MintChip, TokenFactsLine, TokenIcon, TokenPicker } from "./TokenPicker";
import { Refusal, UNCHECKED } from "./Refusal";

const usdc = (a: bigint) => Number(formatUnits(a, 6, 2)).toLocaleString("en-US");
const amount = (a: bigint) => formatUnits(a, 6, 6);
/** in place of a question whose numbers are not on the page any more */
const takenBack = (ask: { symbol: string; made: boolean; unpriced: boolean }): string => `The numbers on this page are no longer those of your ${ask.symbol} launch, so its question was taken back and no USDC was sent. ${ask.made ? `Press Finish launch and it is asked again.${ask.unpriced ? ` ${unpricedEnd()}` : ""}` : "Press Launch again."}`;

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
/** a token account keeps one permission to spend, and the lock's takes its place (token-launch/plans.ts lockIxs) */
const ENDS_OTHERS = " (any permission another app has to spend your test USDC ends with it)";
const Approvals: FC<{ newFeed: boolean; together: boolean; rent: string; symbol: string; /** the insurance stake goes into a lock */ lock: boolean }> = ({ newFeed, together, rent, symbol, lock }) => (
  <ol data-testid="launch-why" className="list-decimal space-y-1 pl-4 text-soft">
    {newFeed ? <li><span className="text-ink">Pay for {symbol}&apos;s price feed</span> ({rent}, once per token). The rest needs that price.</li> : null}
    {together ? <li><span className="text-ink">Open the market</span>: one approval signs four transactions (make its accounts{lock ? ` and the lock for your insurance stake${ENDS_OTHERS}` : ""}; create it with your insurance fund in it; set its price; fill your vault).</li>
      : <><li>Make the market&apos;s accounts{lock ? ` and the lock for your insurance stake${ENDS_OTHERS}` : ""}.</li><li>Create the market, with your insurance fund in it.</li><li>Set its price.</li><li>Fill your vault and open. Your wallet signs one at a time, so it asks for each.</li></>}
  </ol>
);

interface Step { key: StepKey; text: string; cost: ReactNode }
/** the four steps with their costs, on the page before the press; during a launch also where it is */
const Steps: FC<{ steps: Step[]; at: TokenStage | null; note: string | null }> = ({ steps, at, note }) => {
  const now = at === null || at === "check" ? -1 : at === "ready" ? steps.length : ORDER.indexOf(at);
  return (
    <ol data-testid="launch-steps" data-stage={at ?? "idle"} className="divide-y divide-line" aria-live="polite">
      {steps.map((s, i) => {
        const state = i < now ? "done" : i === now ? "now" : "todo";
        return (
          <li key={s.key} data-testid={`launch-step-${s.key}`} data-state={state} className="flex items-start gap-3 py-2">
            <span aria-hidden="true" className={`flex size-[18px] shrink-0 items-center justify-center rounded-full border text-label tabular-nums ${state === "done" ? "border-long/40 text-long" : state === "now" ? "border-act text-act" : "border-line-strong text-soft"}`}>{state === "done" ? "✓" : i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className={state === "now" ? "font-medium text-ink" : "text-ink"}>{s.text}</span>
              {state === "now" && note ? <span data-testid="launch-now" className="mt-0.5 block text-soft">{note}</span> : null}
            </span>
            {at === null && <span className="fig shrink-0 text-right text-soft">{s.cost}</span>}
          </li>
        );
      })}
    </ol>
  );
};

/** a pool sum that was not read: asked for again after these, then once a minute */
export const SUM_AGAIN_MS = [3_000, 10_000, 30_000, 60_000];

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
  const T = useTokenLaunch(ctx, token, onOpened), terms = T.offer?.terms ?? null, rules = useProgramRules(ctx);
  // a press that was refused for words that are old: the words are read again at once
  useEffect(() => { if (T.error?.includes(RULE_CHANGED) || T.error?.includes(RULE_UNREAD) || T.error?.includes(LOCK_UNSEEN)) rules.again(); }, [T.error]); // eslint-disable-line react-hooks/exhaustive-deps
  running.current = T.busy; const gone = useRef<TokenResult | null>(null); // the token that Back left: Forward goes to it again
  /** the token leaves the page. A question about a market that is made stays: it names its own numbers, and that market does not wait for ever */
  const asks = useRef(false), stop = T.reset, reset = useCallback(() => { if (asks.current) return false; stop(); return true; }, [stop]); asks.current = !!T.ask?.made;
  // a pool sum that was not read is asked for again while its token is on the page. It moves no amount that a press sends: a larger vault that it allows is offered with a button of its own
  const [late, setLate] = useState<{ mint: string; usd: number } | null>(null), depth = token ? token.liquidityUsd ?? (late?.mint === token.mint ? late.usd : null) : null;
  const unread = token && depth === null && !T.opened ? token.mint : null;
  useEffect(() => {
    if (!unread) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const again = (n: number): void => { timer = setTimeout(async () => {
      // not asked while nobody looks, nor while a launch runs
      const found = document.hidden || running.current ? [] : await searchTokens(unread).catch(() => []), sum = found.find((x) => x.mint === unread)?.liquidityUsd ?? null;
      if (!alive) return;
      if (sum === null) again(n + 1); else setLate({ mint: unread, usd: sum });
    }, SUM_AGAIN_MS[Math.min(n, SUM_AGAIN_MS.length - 1)]); };
    again(0);
    return () => { alive = false; clearTimeout(timer); };
  }, [unread]);
  // what was launched belongs to the wallet that pressed, like its run in useTokenLaunch: another wallet on this page must not give its market another token's name
  const me = wallet.publicKey?.toBase58(), [sent, setSent] = useOfWallet<Launched | null>(me, null), [finishing, setFinishing] = useOfWallet(me, false), /** what the last press was for: the launch it finished, or the token of a new one */ [last, setLast] = useOfWallet(me, "");
  useEffect(() => {
    const back = () => {
      const to = new URLSearchParams(window.location.search).get("mint");
      if (to) { setLeft(null); if (!running.current && gone.current?.mint === to) { setToken(gone.current); pushed.current = true; } return; } // Forward to a token again
      pushed.current = false; // that history entry is used up, whatever is on screen
      if (running.current) return; // a launch in flight stays on screen
      gone.current = token ?? gone.current; setLeft(token?.mint ?? null); setToken(null); if (reset()) setSent(null);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [token?.mint, reset, setSent]);
  /** back to the start page: one step back when that is where the visitor came from, else the address is just cleared */
  const leave = () => {
    setLeft(token?.mint ?? mint ?? null); setToken(null); if (reset()) setSent(null);
    if (typeof window === "undefined") return;
    if (pushed.current) { pushed.current = false; window.history.back(); } else window.history.replaceState(null, "", window.location.pathname);
  };
  const [lpTyped, setLp] = useState<string | null>(null), lp = lpTyped ?? amount(token && token.liquidityUsd === null ? MIN_LAUNCH_LIQUIDITY : offeredLiquidity(token?.liquidityUsd ?? null)), /* a pool sum that was not read: the smallest vault is offered, and LaunchSettings says why */ [buf, setBuf] = useState(amount(DEFAULT_BUFFER)), [spread, setSpread] = useState<number | null>(null), [ticked, setTicked] = useState(false);
  const [maxLev, setMaxLev] = useState<bigint | undefined>(undefined), /** the vault that a late pool sum allows was taken with its button */ [took, setTook] = useState(false);
  // one fee split for every new market
  const splitRead = useSWR(ctx.dep?.launcher ? ["fee-split", String(ctx.dep.launcher.cfg)] : null, () => readSplit(ctx), { revalidateOnFocus: false }), split = splitRead.data ?? null;
  // another token is another launch: nothing that was typed for the last one goes into it
  useEffect(() => { setSpread(null); setMaxLev(undefined); setTicked(false); setLp(null); setTook(false); setBuf(amount(DEFAULT_BUFFER)); }, [token?.mint]);
  const spreadBps = spread ?? terms?.spreadBps ?? Number(SPREAD.min);
  /** the vault that a pool sum read late allows, whatever stands on the dial: LaunchSettings offers it where it is the larger one */
  const allows = token && token.liquidityUsd === null && depth !== null && !took ? amount(offeredLiquidity(depth)) : undefined;
  const choices: TokenChoices = { spreadBps: BigInt(spreadBps), lpAmount: parseUnits(lp, 6) ?? 0n, bufAmount: parseUnits(buf, 6) ?? 0n, ...(maxLev === undefined ? {} : { maxLevX100: maxLev }) };
  // The yes sends what the press that asked had sent, and the question names it. Where that is the launch on this page, its numbers are locked while the question stands (`held`); should the page show others all the
  // same (they are not per wallet), the question is taken back with a word. A question of a Finish launch, or of another token, has nothing to do with the numbers here
  const held = !!T.ask && !T.ask.finish && T.ask.mint === token?.mint, was = T.ask?.choices;
  const problems = choiceProblems(choices, wallet.publicKey ? usdcBalance : undefined), short = wallet.publicKey && usdcBalance !== undefined && usdcBalance !== null && usdcBalance < choices.lpAmount + choices.bufAmount;
  const flags = terms?.flags ?? token?.check.flags ?? [];
  const powers = [flags.includes("mintable") ? "can mint more of it" : "", flags.includes("freezable") ? "can freeze it" : ""].filter(Boolean);
  /** a tick is asked only where the name copies a known token; an unverified one is said to be so, with its whole address (F35) */
  const mustTick = flags.includes("copycat"), asked = mustTick && T.offer?.phase === "ready";
  /** the spread is not known while the token is being asked about: what stands on the dial until then is nobody's choice */
  const spreadAsked = spread === null && !terms;
  const moved = held && !!was && ((mustTick && !ticked) || was.lpAmount !== choices.lpAmount || was.bufAmount !== choices.bufAmount || (!spreadAsked && was.spreadBps !== choices.spreadBps) || was.maxLevX100 !== choices.maxLevX100);
  useEffect(() => { if (moved && T.ask) T.takeBack(takenBack(T.ask)); }, [moved]); // eslint-disable-line react-hooks/exhaustive-deps
  /** a press: what goes out is kept for the page that follows it */
  const press = (c: TokenChoices, of: { mint: string; symbol: string; resume?: string }, exact = true) => {
    const picked = token?.mint === of.mint ? token : null;
    setSent({ mint: of.mint, symbol: of.symbol, token: picked, choices: c, exact, oiCapUsd: picked ? terms?.oiCapUsd ?? null : null, testOnly: !!picked && !!terms?.testOnly });
    setFinishing(!!of.resume); setLast(of.resume ?? of.mint);
    // "another": the page says beside the button that there is one that is not open, and what a second one costs
    void T.launch(c, { ...of, another: of.resume ? last === of.resume && !!T.error && FINISH_AGAIN().some((x) => T.error!.startsWith(x)) : openAlready || told, saidUnlocked: !rules.lock, stakeLocked: lock && !(of.resume && T.unfinished.some((x) => x.record === of.resume && x.lockable === false)) });
  };
  const symbol = token?.symbol || "this token", there = token && marketsOn ? marketsOn(token.mint) : [];
  // the ones this browser started, then those the chain shows; the same market once
  const half = [...T.unfinished, ...unopened.filter((u) => !T.unfinished.some((x) => x.record === u.record) && u.market !== T.opened).map((u) => ({ ...u, unsure: false, stage: "priced" as const, chose: null, buffered: true, lockable: false }))];
  /** never more than the wallet has: there is no box for it here */
  const atMost = (lpAmount: bigint, besides: bigint): bigint => (wallet.publicKey && usdcBalance != null && usdcBalance > besides && usdcBalance - besides < lpAmount ? usdcBalance - besides : lpAmount);
  // what "Finish launch" sends: the creator's own numbers, with less liquidity when the wallet has less by now; where this browser does not have them, the widest spread and the lowest leverage cap, which protect the liquidity most
  const toFinish = (u: { chose?: TokenChoices | null; buffered?: boolean }): TokenChoices => u.chose ? { ...u.chose, lpAmount: atMost(u.chose.lpAmount, u.buffered ? 0n : u.chose.bufAmount) } : { ...choices, lpAmount: atMost(choices.lpAmount, u.buffered ? 0n : choices.bufAmount), spreadBps: BigInt(WILD_SPREAD_BPS), maxLevX100: choices.maxLevX100 ?? LEVERAGE_CHOICES[0]! };
  /** the same, while a question about that launch stands: what its yes sends */
  const finishes = (u: { record: string; chose?: TokenChoices | null; buffered?: boolean }): TokenChoices => (T.ask?.record === u.record ? T.ask.choices : toFinish(u));
  /** a yes to go without the lock, where that cannot take the stake, stands for that launch with the numbers that the question named (useTokenLaunch) */
  const agreed = (u: { record: string; chose?: TokenChoices | null; buffered?: boolean }): boolean => !u.buffered && T.agreed.get(u.record) === numbersOf(finishes(u));
  /** its SOL, counted as the press counts it (flow.ts): what the steps still to come use, and the floor of lib/tx.ts where a step that makes an account goes out by itself */
  const finishSol = (u: { record: string; stage?: TokenLaunchStage; chose?: TokenChoices | null; buffered?: boolean }): { uses: number; holds: number } => {
    const from = u.stage === "market" || u.stage === "priced" ? u.stage : "made", uses = launchSol(perByte, from, lock).needs;
    return { uses, holds: uses + (!wallet.signAllTransactions || from === "priced" ? SOL_FLOOR_LAMPORTS : 0) };
  };
  const leverageWords = (x?: bigint) => x === undefined ? "leverage automatic" : `leverage up to ${Number(x) / 100}×`;
  const openAlready = !!token && half.some((u) => u.mint === token.mint), /** one of them is there for certain */ sureHalf = !!token && half.some((u) => u.mint === token.mint && !u.unsure);
  /** the last press said what the chain shows and that pressing again is the yes */
  const told = !!T.error && last === token?.mint && [OPEN_ELSEWHERE, OPEN_UNTOLD, inLock(OPEN_ELSEWHERE), inLock(OPEN_UNTOLD)].some((x) => T.error!.startsWith(x));
  const newFeed = terms?.status === "unfunded", together = !!wallet.signAllTransactions, approvals = (newFeed ? 1 : 0) + (together ? 1 : 4);
  const canLaunch = !!wallet.publicKey && !!token && T.offer?.phase === "ready" && problems.length === 0 && (!mustTick || ticked) && !T.busy;

  /** a launch of this wallet runs, and another wallet has picked another token meanwhile: what is on the page is not what runs */
  const other = T.busy && !finishing && !!sent && sent.mint !== token?.mint;
  /** the box of a new launch is not there (none picked, or a token that is refused): what runs is said by itself */
  const alone = !token || other || T.offer?.phase === "refused";

  // devnet SOL, only to offer the free test money where it is missing: it blocks nothing. Not known = nothing is said
  const perByte = useSWR("launch-rent", () => rentPerByte(ctx.conn), { revalidateOnFocus: false }).data, lock = !!rules.stakeLock && !T.plain /* the yes puts it in without */, takes = launchSol(perByte, "none", lock);
  const needLamports = takes.needs + (terms?.status === "unfunded" ? terms.lamports : 0), owner = wallet.publicKey;
  /** what the wallet must hold: a wallet that signs one step at a time is asked for the floor of lib/tx.ts at each step that makes an account */
  const holds = needLamports + (owner && !wallet.signAllTransactions ? SOL_FLOOR_LAMPORTS : 0);
  const lamports = useSWR(owner && typeof ctx.conn?.getBalance === "function" ? ["launch-sol", owner.toBase58()] : null, () => ctx.conn.getBalance(owner!), { refreshInterval: (d) => (d !== undefined && d < holds ? 5_000 : 0) }).data;
  const lowSol = !!owner && lamports !== undefined && lamports < holds;
  /** the figure Details hold as "You earn" */
  const earns = split ? openMoney(EXAMPLE_OPEN, BigInt(spreadBps), split).net : null;
  /** a wallet that signs one step at a time would be stopped at a later step without the floor, with the first ones paid: said on the button, and the press (flow.ts) counts it too */
  const stepShort = lowSol && !wallet.signAllTransactions;
  /** why the button is off, said in it; what turns it off is `canLaunch` and `stepShort` */
  const why = (canLaunch && !stepShort) || T.busy ? null
    : T.offer?.phase === "failed" ? (T.offer.full ? "No room for new tokens now" : "The check did not finish")
    : T.offer?.phase !== "ready" ? "Checking the pool's owners"
    : short ? `Not enough test USDC: you have ${usdc(usdcBalance!)}`
    : problems.length ? "Change the amounts"
    : stepShort ? "Not enough devnet SOL"
    : mustTick && !ticked ? "Copied name: tick the check" : null;

  /** what the button and "You pay" do not say already: too little money is said by them */
  const reasons = choiceProblems(choices);

  const elapsed = useElapsed(T.busy);
  const note = !T.busy ? null
    : T.stage === "feed" ? (T.feed ? `${Math.min(T.feed.reported, PUSHERS)} of ${PUSHERS} price servers ready, ${QUORUM} needed. Usually under half a minute.` : T.status ?? "Asking for the price feed…")
    : T.status ?? "Approve in your wallet.";
  const steps: Step[] = [
    { key: "feed", text: `Price feed for ${symbol}`, cost: !terms ? "–" : newFeed ? sol(terms.lamports) : "running already" },
    { key: "market", text: "Create the market", cost: `${usdc(choices.bufAmount)} USDC + up to ${sol(takes.market)}` },
    { key: "price", text: "Set its price", cost: `up to ${sol(takes.price)}` },
    { key: "open", text: "Fill your vault", cost: `${usdc(choices.lpAmount)} USDC + up to ${sol(takes.open)}` },
  ];

  if (T.opened && sent) return <LaunchDone ctx={ctx} market={T.opened} creator={wallet.publicKey ?? null} launched={sent} split={/* a finished launch may stand under an earlier config, with that one's split */ finishing ? null : split} plainStake={T.plainStake} onAgain={leave} />;

  /** what stopped the last press. Where that is a question, it has its two answers under it */
  const stopped = !T.error ? null : (
    <div className="flex flex-col gap-2">
      <p data-testid="launch-error" data-paused={T.paused} role="alert" className={`break-words ${T.paused ? "text-warn" : "text-short"}`}>{T.ask ? `${T.ask.symbol}: ` : ""}{T.error}</p>
      {T.ask && <p data-testid="launch-ask-sends" className="text-ink">Staking without the lock sends {usdc(T.ask.choices.lpAmount)} USDC into the vault and {usdc(T.ask.choices.bufAmount)} USDC into the insurance fund; spread {Number(T.ask.choices.spreadBps) / 100}%, {leverageWords(T.ask.choices.maxLevX100)}.</p>}
      {T.ask && <div data-testid="launch-ask" className="flex flex-wrap gap-2">
        {/* what stops the yes is told of that launch: its next Finish launch is the yes to it */}
        <Button data-testid="launch-ask-unlocked" onClick={() => { if (T.ask!.record) setLast(T.ask!.record); T.ask!.yes(); }}>Stake without the lock</Button>
        <Button data-testid="launch-ask-stop" kind="quiet" onClick={T.ask.no}>Stop here, {T.ask.made ? "finish" : "launch"} later</Button>
      </div>}
    </div>
  );

  return (
    <div data-testid="launch-panel" className="flex flex-col gap-1">
      {!T.busy && half.map((u) => { const c = finishes(u), less = u.chose && c.lpAmount < u.chose.lpAmount, { uses, holds: has } = finishSol(u); return (
        <Notice key={u.record} tone="warn" testid={`launch-unfinished-${u.record}`} className="flex-wrap">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-64 text-ink">Your {u.symbol} market is not open yet. {/* said only of a stake that was read from the chain: what the list of markets gives as buffered was not */ T.unfinished.some((x) => x.record === u.record && x.buffered && !x.taken) && !u.unsure ? <span data-testid="launch-stake-in" className="block">{`Your ${"locked" in u && u.locked && u.chose ? `${usdc(u.chose.bufAmount)} USDC ` : ""}insurance stake is already in this market: finishing does not take it again.`} Not finishing? <Link className="text-act underline" href="/portfolio#markets">Your portfolio</Link> says how to take it back.</span> : null}<span className="text-soft">{u.unsure ? "It is not known yet whether the first step arrived. There is no market yet. Wait 5 minutes, or forget it: only rent is lost, no USDC. " : ""}{`Finish: ${usdc(c.lpAmount)} USDC vault${u.buffered ? "" : `, ${usdc(c.bufAmount)} USDC insurance`}, spread ${Number(c.spreadBps) / 100}%, ${leverageWords(c.maxLevX100)}.${!u.chose ? " Cautious settings: yours are not in this browser." : less ? ` You chose ${usdc(u.chose.lpAmount)}, your wallet ${T.ask?.record === u.record ? "had" : "has"} less.` : ""}${"leaving" in u && u.leaving ? " Your insurance withdrawal stands: once taken out, it covers nothing." : ""}`}</span> <span data-testid="launch-finish-costs">{`+ up to ${sol(uses)} setup, not returned, and more if its price feed has stopped.${has > uses ? ` Your wallet needs ${sol(has)}; what is not used stays in it.` : ""} Traders can win all of your vault. ${rules.lock ? LOCK_PLAIN : `One open position, however small, keeps it locked in. ${START_STAYS}`}${!lock || u.buffered || u.lockable === false ? "" : agreed(u) ? " The lock is tried again. Where it cannot take your insurance stake, that goes in without it, as you said." : ` ${rules.lock ? "The program holds what you start with in the insurance fund too. Until then it pays traders' losses, so it can get smaller." : HELD_RULE}`}`}{rules.lock ? <> <Help label="the lock">{LOCK_RULE}</Help></> : null}</span></p>
            <div className="flex gap-2">
              <Button data-testid="launch-finish" disabled={!wallet.publicKey} onClick={() => press(c, { mint: u.mint, symbol: u.symbol, resume: u.record }, !!u.chose)}>Finish launch</Button>
              {u.unsure && <Button kind="quiet" data-testid="launch-forget" onClick={() => T.forget(u.record)}>Forget it</Button>}
            </div>
          </div>
        </Notice>
      ); })}

      {!token || other ? (T.busy ? null : (
        <Card pad>
          <div className="flex flex-col gap-2">
            <TokenPicker onPick={pick} initial={mint && mint !== left ? mint : undefined} />
            {wallet.publicKey && (usdcBalance === 0n || lamports === 0) ? faucet : null}
          </div>
        </Card>
      )) : (
        <Card pad testid="launch-token">
          <div className="flex items-center gap-3">
            <TokenIcon token={token} size={40} />
            <h2 className="min-w-0 flex-1 truncate text-market font-semibold text-ink">{token.symbol} <span className="text-body font-normal text-soft">{token.name}</span></h2>
            {!T.busy && <Button aria-label="Change the token" data-testid="launch-change" onClick={leave}>Change</Button>}
          </div>
          <div className="mt-1 text-soft"><MintChip mint={token.mint} /></div>
          {/* with a wallet the button says this */}
          {T.offer?.phase === "asking" && !wallet.publicKey && <p data-testid="launch-asking" role="status" className="mt-2 text-soft">Checking the pool's owners…</p>}
          {T.offer?.phase === "refused" && <Refusal testid="launch-refused" className="mt-2" reasons={T.offer.reasons} again={T.askAgain} />}
          {T.offer?.phase === "failed" && <div data-testid="launch-offer-failed" role="alert" className="mt-2">{T.offer.full ? <p className="text-warn">{T.offer.problem}</p> : <><p className="font-semibold text-warn">{UNCHECKED}.</p><p className="text-soft">{T.offer.problem}</p></>}<Button className="mt-1.5" onClick={T.askAgain}>Try again</Button></div>}
          {there.length > 0 && !T.busy && <p data-testid="launch-exists" className="mt-2 text-ink">Already trading: <Link className="text-act underline" href={`/trade/${there[0].address}`}>{there[0].name}</Link></p>}
          {needsMintCheck(flags) && !asked && <p data-testid="launch-flags" className="mt-2 text-warn">Token is {flagWords(flags).join(", ")}: <span className="break-all text-ink">{token.mint}</span></p>}
          {!!powers.length && (!needsMintCheck(flags) || asked) && <p data-testid="launch-powers" className="mt-2 text-warn">Whoever controls this token {powers.join(" and ")}.</p>}
          {asked && (
            <label className="mt-2 flex min-h-10 items-start gap-2"><input data-testid="launch-mint-tick" type="checkbox" className="mt-0.5 size-4 shrink-0 accent-act" checked={ticked} disabled={held || T.busy} onChange={(e) => setTicked(e.target.checked)} />
              <span>This name copies a known token. This is the one I mean: <span className="break-all">{token.mint}</span></span></label>
          )}
        </Card>
      )}
      {alone && T.busy && <Card pad><p data-testid="launch-finishing" className="text-ink">{other ? "Launching" : "Finishing"} {sent?.symbol}.</p></Card>}

      {!token && !T.busy && <CreateStart onPick={pick} hasMarket={marketsOn && ((x) => !!marketsOn(x).length)} latest={latest} />}

      {token && !other && T.offer?.phase !== "refused" && (
        <LaunchSettings lockHelp={<Help label="when it comes back">{LOCK_RULE} {lock ? HELD_RULE : STAKE_RULE}</Help>} locks={rules.lock} stakeLocked={lock} named={Object.hasOwn(namedPools(), token.mint)} terms={terms} depthUsd={depth} allows={allows} onAllows={() => setTook(true)} lp={lp} setLp={setLp} buf={buf} setBuf={setBuf} spreadBps={spreadBps} setSpread={setSpread} maxLevX100={maxLev} setMaxLev={setMaxLev} split={split} busy={T.busy} held={held}
          more={<div className="flex flex-col gap-3 border-t border-line pt-3">
            {!T.busy && <Steps steps={steps} at={null} note={null} />}
            {!T.busy && <div data-testid="launch-prompts"><p data-testid="launch-approvals" className="mb-1 text-ink">{approvals} wallet approval{approvals === 1 ? "" : "s"}</p><Approvals lock={lock} newFeed={newFeed} together={together} rent={terms?.status === "unfunded" ? sol(terms.lamports) : ""} symbol={token.symbol} /></div>}
            <TokenFactsLine token={{ ...token, liquidityUsd: depth }} />
          </div>}>
          <Card pad>
            <div className="flex flex-col gap-3">
              {T.busy && <Steps steps={steps} at={T.stage} note={note} />}
              {/* what is finished is another launch, with amounts of its own: these are not they */}
              {T.busy && finishing ? <p data-testid="launch-finishing" className="text-ink">Finishing {sent?.symbol}{sent ? `: ${usdc(sent.choices.lpAmount)} USDC into its vault` : ""}.</p> : <div data-testid="launch-terms">
                <Facts boxed testid="launch-pay">
                  <Fact label="You pay" /* what the press asks the wallet to have: a launch spends less, and what is not spent stays there */ sub={<>{`+ ${terms ? `up to ${sol(needLamports)}` : "…"}`} setup, not returned{terms && holds > needLamports ? `. Your wallet needs ${sol(holds)}, as it signs one step at a time` : ""}</>}>{usdc(choices.lpAmount + choices.bufAmount)} USDC</Fact>
                  {/* the dial is put away while a launch runs: the vault is said here then */}
                  {T.busy && <Fact label="Vault">{usdc(choices.lpAmount)} USDC</Fact>}
                  <Fact label="Incl. insurance" sub={`can be lost, like the vault; ${!lock ? "stays in while the market runs, a rule of this site for now" : rules.lock ? "locked in too" : "the program holds it until the market has ended, or 7 days after a public notice"}`}>{usdc(choices.bufAmount)} USDC</Fact>
                  {!T.busy && ctx.dep?.launcher ? <Fact label="You earn" sub={<>per {dollars(Number(EXAMPLE_OPEN / 1_000_000n))} traders open,{" "}<br />mostly into your vault <Help label="what you earn" align="right">Counted before the price moves. Most of it is the spread, which stays in your vault; your share of the fees is yours to claim.</Help></>}>{earns === null ? (splitRead.error ? "–" : "…") : <span className={earns < 0n ? "text-short" : "text-long"}>{earns < 0n ? `−${cents(-earns)}` : `+${cents(earns)}`}</span>}</Fact> : null}
                </Facts>
                {/* a locked pool says when in the sentence beside what can be lost (LaunchRisk) */}
                {!T.busy && !rules.lock && <p data-testid="launch-start-stays" className="mt-2 text-label text-soft">{`${START_STAYS} ${NO_END}`} <Help label="when it comes back">{`${START_RULE} What is above it you can take out while nobody has a position.`} {lock ? HELD_RULE : STAKE_RULE}</Help></p>}
              </div>}
              {T.busy ? <p data-testid="launch-elapsed" className="tabular-nums text-soft">Working: {elapsed} s. {!finishing && !T.goingOn && (T.stage === "check" || T.stage === "feed") ? "If closed, press Launch again." : "If closed, press Finish launch. Do not start a second one."}</p> : null}
              {!T.busy && T.offer?.phase === "ready" && reasons.length > 0 && <ul data-testid="launch-problems" className="space-y-1 text-warn">{reasons.map((p) => <li key={p}>{p}</li>)}</ul>}
              {!T.busy && openAlready && <p data-testid="launch-second" className="text-warn">{sureHalf ? "Launching here makes a second market and pays again. Finish launch is above." : "Your earlier launch may still arrive: see above. Launching here may make a second market and pay again."}</p>}
              {!wallet.publicKey ? (
                <div className="flex flex-col [&_button]:min-h-11 [&_button]:w-full"><ConnectButton /></div>
              ) : <Button data-testid="launch-submit" kind="act" size="l" full disabled={!canLaunch || stepShort} why={why} busy={T.busy} busyText="Launching" onClick={() => token && press(choices, { mint: token.mint, symbol: token.symbol })}>Launch {token.symbol}</Button>}
              {!T.busy && lowSol && <p data-testid="launch-low-sol" className="text-warn">Not enough devnet SOL for setup: you have {(Math.floor(lamports! / 1e6) / 1e3).toFixed(3)}, your wallet needs {terms ? "" : "at least "}{(Math.ceil(holds / 1e6) / 1e3).toFixed(3)}.</p>}
              {!T.busy && (short || lowSol) ? faucet : null}
              {stopped}
            </div>
          </Card>
        </LaunchSettings>
      )}
      {alone && T.error && (T.ask ? <div className="px-3">{stopped}</div> : <p data-testid="launch-error" role="alert" className="px-3 text-warn">{T.error}</p>)}
      {alone && T.busy && <Card pad><Steps steps={steps.map((s) => ({ ...s, text: s.key === "feed" ? "Price feed" : s.text }))} at={T.stage} note={note} /><p data-testid="launch-elapsed" className="mt-2 tabular-nums text-soft">Working: {elapsed} s.</p></Card>}
    </div>
  );
};
