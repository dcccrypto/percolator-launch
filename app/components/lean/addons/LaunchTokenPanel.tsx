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
import { Button, Card, Fact, Facts, Notice } from "@/components/lean/kit";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useTokenLaunch } from "@/hooks/lean/addons/useTokenLaunch";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { choiceProblems, DEFAULT_BUFFER, offeredLiquidity, SPREAD, launchSol, rentPerByte, solUp as sol, type TokenChoices, type TokenStage } from "@/lib/engine/addons/token-launch";
import { OPEN_ELSEWHERE, OPEN_UNTOLD } from "@/lib/engine/addons/token-launch/flow";
import { WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { readSplit } from "@/lib/engine/addons/launcher/earnings";
import { LaunchRisk, LaunchSettings } from "./LaunchSettings";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { flagWords, needsMintCheck, PUSHERS, QUORUM, type TokenResult } from "@/lib/feeds/client";
import { MintChip, TokenFactsLine, TokenIcon, TokenPicker } from "./TokenPicker";

const usdc = (a: bigint) => Number(formatUnits(a, 6, 2)).toLocaleString("en-US");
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
  <ol data-testid="launch-why" className="list-decimal space-y-1 pb-1 pl-4 text-soft">
    {newFeed ? <li><span className="text-ink">Pay for {symbol}&apos;s price feed</span> ({rent}, once per token). The price servers start only when it is paid, and the rest needs their price.</li> : null}
    {together ? <li><span className="text-ink">Open the market</span>: one approval signs four transactions (make its accounts; create it with your insurance fund in it; set its price; fill your vault).</li>
      : <><li>Make the market&apos;s accounts.</li><li>Create the market, with your insurance fund in it.</li><li>Set its price.</li><li>Fill your vault and open. Your wallet signs one at a time, so it asks for each.</li></>}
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
            <span className="fig shrink-0 text-right text-soft">{s.cost}</span>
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
  // one fee split for every new market
  const split = useSWR(ctx.dep?.launcher ? ["fee-split", String(ctx.dep.launcher.cfg)] : null, () => readSplit(ctx), { revalidateOnFocus: false }).data ?? null;
  useEffect(() => { setSpread(null); setMaxLev(undefined); setTicked(false); }, [token?.mint]);
  const spreadBps = spread ?? terms?.spreadBps ?? Number(SPREAD.min);
  const choices: TokenChoices = { spreadBps: BigInt(spreadBps), lpAmount: parseUnits(lp, 6) ?? 0n, bufAmount: parseUnits(buf, 6) ?? 0n, ...(maxLev === undefined ? {} : { maxLevX100: maxLev }) };
  const problems = choiceProblems(choices, wallet.publicKey ? usdcBalance : undefined), short = wallet.publicKey && usdcBalance !== undefined && usdcBalance !== null && usdcBalance < choices.lpAmount + choices.bufAmount;
  const flags = terms?.flags ?? token?.check.flags ?? [];
  /** a tick is asked only where the name copies a known token; an unverified one is said to be so, with its whole address (F35) */
  const mustTick = flags.includes("copycat"), asked = mustTick && T.offer?.phase === "ready";
  const [sent, setSent] = useState<Launched | null>(null), [finishing, setFinishing] = useState(false);
  /** a press: what goes out is kept for the page that follows it */
  const press = (c: TokenChoices, of: { mint: string; symbol: string; resume?: string }, exact = true) => {
    const picked = token?.mint === of.mint ? token : null;
    setSent({ mint: of.mint, symbol: of.symbol, token: picked, choices: c, exact, oiCapUsd: picked ? terms?.oiCapUsd ?? null : null, testOnly: !!picked && !!terms?.testOnly });
    setFinishing(!!of.resume);
    // "another": the page says beside the button that there is one that is not open, and what a second one costs
    void T.launch(c, { ...of, another: !of.resume && (openAlready || told) });
  };
  const symbol = token?.symbol || "this token", there = token && marketsOn ? marketsOn(token.mint) : [];
  // the ones this browser started, then those the chain shows; the same market once
  const half = [...T.unfinished, ...unopened.filter((u) => !T.unfinished.some((x) => x.record === u.record) && u.market !== T.opened).map((u) => ({ ...u, unsure: false, chose: null, buffered: true }))];
  /** never more than the wallet has: there is no box for it here */
  const atMost = (lpAmount: bigint, besides: bigint): bigint => (wallet.publicKey && usdcBalance != null && usdcBalance > besides && usdcBalance - besides < lpAmount ? usdcBalance - besides : lpAmount);
  // what "Finish launch" sends: the creator's own numbers, with less liquidity when the wallet has less by now; where this browser does not have them, the widest spread and the lowest leverage cap, which protect the liquidity most
  const toFinish = (u: { chose?: TokenChoices | null; buffered?: boolean }): TokenChoices => u.chose ? { ...u.chose, lpAmount: atMost(u.chose.lpAmount, u.buffered ? 0n : u.chose.bufAmount) } : { ...choices, lpAmount: atMost(choices.lpAmount, u.buffered ? 0n : choices.bufAmount), spreadBps: BigInt(WILD_SPREAD_BPS), maxLevX100: choices.maxLevX100 ?? LEVERAGE_CHOICES[0]! };
  const leverageWords = (x?: bigint) => x === undefined ? "leverage automatic" : `leverage never above ${Number(x) / 100}×`;
  const openAlready = !!token && half.some((u) => u.mint === token.mint);
  /** the last press said what the chain shows and that pressing again is the yes */
  const told = !!T.error && [OPEN_ELSEWHERE, OPEN_UNTOLD].some((x) => T.error!.startsWith(x));
  const newFeed = terms?.status === "unfunded", together = !!wallet.signAllTransactions, approvals = (newFeed ? 1 : 0) + (together ? 1 : 4);
  const canLaunch = !!wallet.publicKey && !!token && T.offer?.phase === "ready" && problems.length === 0 && (!mustTick || ticked) && !T.busy;

  // devnet SOL, only to offer the free test money where it is missing: it blocks nothing. Not known = nothing is said
  const perByte = useSWR("launch-rent", () => rentPerByte(ctx.conn), { revalidateOnFocus: false }).data, takes = launchSol(perByte);
  const needLamports = takes.needs + (terms?.status === "unfunded" ? terms.lamports : 0), owner = wallet.publicKey;
  const lamports = useSWR(owner && typeof ctx.conn?.getBalance === "function" ? ["launch-sol", owner.toBase58()] : null, () => ctx.conn.getBalance(owner!), { refreshInterval: (d) => (d !== undefined && d < needLamports ? 5_000 : 0) }).data;
  const lowSol = !!owner && lamports !== undefined && lamports < needLamports;
  /** why the button is off, said in it; what turns it off is `canLaunch` alone */
  const why = canLaunch || T.busy ? null
    : T.offer?.phase === "failed" ? (T.offer.full ? "No room for new tokens now" : "The check did not finish")
    : T.offer?.phase !== "ready" ? "Checking the token"
    : short ? `Not enough test USDC: $${usdc(choices.lpAmount + choices.bufAmount)} needed`
    : problems.length ? "Change the amounts"
    : mustTick && !ticked ? "Copied name: tick the check" : null;

  /** the tick is at the top of the page: named here too, with where it is */
  const reasons = wallet.publicKey && mustTick && !ticked ? [...problems, "Tick the token address check above before launching."] : problems;

  const elapsed = useElapsed(T.busy);
  const note = !T.busy ? null
    : T.stage === "feed" ? (T.feed ? `${Math.min(T.feed.reported, PUSHERS)} of ${PUSHERS} price servers have reported; ${QUORUM} must agree. Each needs at least 10 seconds of readings of the token's pools, so this can take up to a minute.` : T.status ?? "Asking for the price feed…")
    : T.status ?? "Approve in your wallet.";
  const steps: Step[] = [
    { key: "feed", text: `Price feed for ${symbol}`, cost: !terms ? "–" : newFeed ? sol(terms.lamports) : "running already" },
    { key: "market", text: "Create the market and its insurance fund", cost: `${usdc(choices.bufAmount)} USDC and up to ${sol(takes.market)}` },
    { key: "price", text: "Set its price", cost: `up to ${sol(takes.price)}` },
    { key: "open", text: "Fill your vault and open", cost: `${usdc(choices.lpAmount)} USDC and up to ${sol(takes.open)}` },
  ];

  if (T.opened && sent) return <LaunchDone ctx={ctx} market={T.opened} creator={wallet.publicKey ?? null} launched={sent} split={/* a finished launch may stand under an earlier config, with that one's split */ finishing ? null : split} onAgain={leave} />;

  return (
    <div data-testid="launch-panel" className="flex flex-col gap-1">
      {!T.busy && half.map((u) => (
        <Notice key={u.record} tone="warn" testid={`launch-unfinished-${u.record}`} className="flex-wrap">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-64 text-ink">Your {u.symbol} market is not open yet. <span className="text-soft">{u.unsure ? "It is not known yet whether the first step, which only makes empty accounts, reached the network. There is no market yet. That is settled within five minutes, and then you can go on here. You can also forget it: if that step did arrive, only the rent of those accounts is spent, none of your USDC." : `Finishing puts ${usdc(toFinish(u).lpAmount)} USDC into your vault${u.buffered ? "" : ` and ${usdc(toFinish(u).bufAmount)} USDC into the insurance fund`}, with a spread of ${Number(toFinish(u).spreadBps) / 100}% and ${leverageWords(toFinish(u).maxLevX100)}.${!u.chose ? " This browser does not have your choices, so these are the cautious ones." : toFinish(u).lpAmount < u.chose.lpAmount ? ` You chose ${usdc(u.chose.lpAmount)} USDC, but your wallet has less now.` : ""}${"leaving" in u && u.leaving ? " You have asked to withdraw your stake in its insurance fund. Finishing opens the market all the same, and once you take the stake out nothing of it covers losses there." : ""}`}</span></p>
            <div className="flex gap-2">
              <Button data-testid="launch-finish" disabled={!wallet.publicKey} onClick={() => press(toFinish(u), { mint: u.mint, symbol: u.symbol, resume: u.record }, !!u.chose)}>Finish launch</Button>
              {u.unsure && <Button kind="quiet" data-testid="launch-forget" onClick={() => T.forget(u.record)}>Forget it</Button>}
            </div>
          </div>
        </Notice>
      ))}

      {!token ? (T.busy ? null : (
        <Card pad>
          <div className="flex flex-col gap-2">
            <TokenPicker onPick={pick} initial={mint && mint !== left ? mint : undefined} />
            <Button kind="act" size="l" full data-testid="launch-pick-first" why="Pick a token">Launch</Button>
            {wallet.publicKey && (usdcBalance === 0n || lamports === 0) ? faucet : null}
          </div>
        </Card>
      )) : (
        <Card pad testid="launch-token">
          <div className="flex items-center gap-3">
            <TokenIcon token={token} size={40} />
            <h2 className="min-w-0 flex-1 truncate text-market font-semibold text-ink">{token.symbol} <span className="text-body font-normal text-soft">{token.name}</span></h2>
            {!T.busy && <Button aria-label="Choose another token" data-testid="launch-change" onClick={leave}>Change</Button>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 text-soft"><MintChip mint={token.mint} /><details className="open:basis-full"><summary className="inline-flex min-h-10 cursor-pointer select-none items-center underline decoration-line-strong underline-offset-4">Facts</summary><TokenFactsLine token={token} /></details></div>
          {T.offer?.phase === "asking" && <p data-testid="launch-asking" role="status" className="mt-2 text-soft">Checking the token's pools…</p>}
          {T.offer?.phase === "refused" && <div data-testid="launch-refused" role="alert" className="mt-2 text-warn">{T.offer.reasons.map((r) => <p key={r}>{r}</p>)}</div>}
          {T.offer?.phase === "failed" && <p data-testid="launch-offer-failed" role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-warn">{T.offer.problem} <Button onClick={T.askAgain}>Try again</Button></p>}
          {there.length > 0 && !T.busy && <p data-testid="launch-exists" className="mt-2 text-ink">There is a {token.symbol} market already: <Link className="text-act underline" href={`/trade/${there[0].address}`}>trade {there[0].name}</Link>. You can still launch your own.</p>}
          {needsMintCheck(flags) && !asked && <p data-testid="launch-flags" className="mt-2 text-warn">This token is {flagWords(flags).join(", ")}. Its address: <span className="break-all text-ink">{token.mint}</span></p>}
          {asked && (
            <label className="mt-2 flex min-h-10 items-start gap-2"><input data-testid="launch-mint-tick" type="checkbox" className="mt-0.5 size-4 shrink-0 accent-act" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              <span>This token is {flagWords(flags).join(", ")}: its name copies a known token. I checked that this is the one I mean: <span className="break-all">{token.mint}</span></span></label>
          )}
        </Card>
      )}
      {!token && T.busy && <Card pad><p data-testid="launch-finishing" className="text-ink">Finishing your {sent?.symbol} market.</p></Card>}

      {!token && !T.busy && <CreateStart onPick={pick} hasMarket={(x) => !!marketsOn?.(x).length} latest={latest} />}

      {token && T.offer?.phase !== "refused" && (
        <>
          <LaunchSettings terms={terms} depthUsd={token.liquidityUsd} lp={lp} setLp={setLp} buf={buf} setBuf={setBuf} spreadBps={spreadBps} setSpread={setSpread} maxLevX100={maxLev} setMaxLev={setMaxLev} split={split} busy={T.busy} />

          <Card pad>
            <div className="flex flex-col gap-3">
              {!T.busy && <LaunchRisk wild={!!terms && terms.spreadBps >= WILD_SPREAD_BPS} />}
              <Steps steps={steps} at={T.busy ? T.stage : null} note={note} />
              <Facts boxed testid="launch-pay"><Fact label="You pay" /* what the press asks the wallet to have: a launch spends less, and what is not spent stays there */ sub={`+ ${terms ? `up to ${sol(needLamports)}` : "…"}`}>{usdc(choices.lpAmount + choices.bufAmount)} USDC</Fact></Facts>
              {T.busy ? <p data-testid="launch-elapsed" className="tabular-nums text-soft">Working: {elapsed} s. {!finishing && (T.stage === "check" || T.stage === "feed") ? "If the page closes, press Launch again: a price feed that is paid for is not paid again." : "If the page closes, come back and press Finish launch. Do not start a second one."}</p> : null}
              {!T.busy && T.offer?.phase === "ready" && reasons.length > 0 && <ul data-testid="launch-problems" className="space-y-1 text-warn">{reasons.map((p) => <li key={p}>{p}</li>)}</ul>}
              {!T.busy && openAlready && <p data-testid="launch-second" className="text-warn">You have a {token.symbol} market that is not open yet. Finish launch (above) continues it. Launching here makes a second market and pays again.</p>}
              {!wallet.publicKey ? (
                <div className="flex flex-col gap-2 [&_button]:min-h-11 [&_button]:w-full">
                  <Button kind="act" size="l" full data-testid="launch-connect-first" why="Connect a wallet">Launch {token.symbol}</Button>
                  <ConnectButton />
                </div>
              ) : <Button data-testid="launch-submit" kind="act" size="l" full disabled={!canLaunch} why={why} busy={T.busy} busyText="Launching" onClick={() => token && press(choices, { mint: token.mint, symbol: token.symbol })}>Launch {token.symbol}</Button>}
              {!T.busy && lowSol && <p data-testid="launch-low-sol" className="text-warn">Your wallet needs about {sol(needLamports)} on devnet.</p>}
              {!T.busy && (short || lowSol) ? faucet : null}
              {!T.busy && (
                <details data-testid="launch-prompts" className="text-soft">
                  <summary className="flex min-h-10 cursor-pointer select-none items-center justify-center underline decoration-line-strong underline-offset-4"><span data-testid="launch-approvals">{approvals} wallet approval{approvals === 1 ? "" : "s"}</span></summary>
                  <Approvals newFeed={newFeed} together={together} rent={terms?.status === "unfunded" ? sol(terms.lamports) : ""} symbol={token.symbol} />
                </details>
              )}
              {T.error && <p data-testid="launch-error" data-paused={T.paused} role="alert" className={`break-words ${T.paused ? "text-warn" : "text-short"}`}>{T.error}</p>}
            </div>
          </Card>
        </>
      )}
      {!token && T.error && <p data-testid="launch-error" role="alert" className="px-3 text-warn">{T.error}</p>}
      {!token && T.busy && <Card pad><Steps steps={steps.map((s) => ({ ...s, text: s.key === "feed" ? "Price feed" : s.text }))} at={T.stage} note={note} /><p data-testid="launch-elapsed" className="mt-2 tabular-nums text-soft">Working: {elapsed} s.</p></Card>}
    </div>
  );
};
