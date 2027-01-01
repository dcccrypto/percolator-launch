"use client";

/** Launching a market on a token: the offer for the picked token, the one press, and the launches of this wallet that stopped half way (lib/engine/addons/token-launch). */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePress } from "@/hooks/lean/usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { NO_MONEY } from "@/lib/engine/program-errors";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { invalidateReads } from "@/lib/engine/poll";
import { rememberAccount } from "@/lib/engine/scan";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { browserLaunchStore } from "@/lib/engine/addons/launcher";
import { LockAsk, priceWent, type PlainOk } from "@/lib/engine/addons/token-launch/flow";
import { noteLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { choicesOf, forgetLaunch, launchTokenFlow, LaunchPaused, numbersOf, TOKEN_TERMS, TokenRefused, unfinishedHere, type PendingStore, type TokenChoices, type TokenLaunchStage, type TokenStage } from "@/lib/engine/addons/token-launch";
import { BusyError, feedGiven, FullError, requestFeed, type FeedOffer, type FeedRead, type TokenResult } from "@/lib/feeds/client";
import { notePress } from "@/lib/obs/report/client";
import { txFailure } from "@/lib/obs/report/press";
import { countStep } from "@/lib/obs/steps";

/** a question the server could not answer is asked again by itself after these waits */
export const OFFER_AGAIN_MS = [2_000, 5_000, 10_000, 20_000];
export interface Offer { phase: "asking" | "ready" | "refused" | "failed"; terms: FeedOffer | null; reasons: string[]; problem: string | null; /** the price servers have no place for one more token */ full?: boolean }
export interface Unfinished { record: string; market: string; mint: string; symbol: string; /** it is not known yet whether its first transaction landed */ unsure: boolean; /** where it stands on the chain */ stage?: TokenLaunchStage; /** what the creator chose at the start */ chose?: TokenChoices | null; /** its loss buffer is in */ buffered?: boolean; /** ... in the program's lock */ locked?: boolean; /** ... and was taken out again */ taken?: boolean; /** false = its market is there, and no lock was made for its stake: that goes in without */ lockable?: boolean; /** ... and its withdrawal is asked for */ leaving?: boolean }
/** what one press was for */
export interface Press { mint: string; symbol: string; resume?: string; another?: boolean; saidUnlocked?: boolean; stakeLocked?: boolean; plainOk?: PlainOk }
export interface TokenLaunch {
  offer: Offer | null; askAgain: () => void;
  busy: boolean; stage: TokenStage | null; feed: FeedRead | null; status: string | null;
  /** what stopped the last press; `paused` = nothing is lost and the same button goes on */ error: string | null; paused: boolean;
  /** this press is the yes to the question, for a launch that is on the chain already */ goingOn: boolean;
  /** the press that runs is the yes to the question: its stake goes in without the lock */ plain: boolean;
  /** the last press stopped to ask whether the stake goes in without the lock (`error` is the question). `yes` presses again with that; `no` leaves the launch where it is. `made`: there is one to finish; `unpriced`: its market has no price yet; `finish`: it was asked of a Finish launch, so the numbers of the page's own launch have no part in it; `choices`: what the yes sends */ ask: { symbol: string; mint: string; made: boolean; unpriced: boolean; finish: boolean; record: string | null; choices: TokenChoices; yes: () => void; no: () => void } | null;
  /** the question is taken back, and `words` stand in its place */ takeBack: (words: string) => void;
  /** the yes that stands, by record: the numbers it was said of (`numbersOf`). It stands after a press that stopped for the price alone, for that launch and those numbers, while this page is open. The next Finish tries the lock as every press does, and where it would ask again that yes is the answer */ agreed: ReadonlyMap<string, string>;
  /** the market that the last press opened */ opened: string | null; /** ... with its stake outside the lock that the page had said */ plainStake: boolean; reset: () => void;
  unfinished: Unfinished[];
  launch: (choices: TokenChoices, of: Press) => Promise<void>;
  /** a launch whose fate is not known is not waited for any longer */ forget: (record: string) => void;
}

let shared: PendingStore | null = null;
const NONE_AGREED: ReadonlyMap<string, string> = new Map();
const defaultStore = (): PendingStore => (shared ??= browserLaunchStore());

/** what the server offers for this token now; asked again when the wallet comes back to a token, never while a launch runs */
function useOffer(token: TokenResult | null): { offer: Offer | null; askAgain: () => void } {
  const [n, setN] = useState(0), [offer, setOffer] = useState<{ mint: string; o: Offer } | null>(null), mint = token?.mint;
  useEffect(() => {
    if (!mint) { setOffer(null); return; }
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const put = (o: Partial<Offer> & Pick<Offer, "phase">) => { if (alive) setOffer({ mint, o: { terms: null, reasons: [], problem: null, ...o } }); };
    const ask = (i: number): void => void requestFeed(mint, fetch, true).then((r) => put(r.status === "refused" ? { phase: "refused", reasons: r.reasons } : { phase: "ready", terms: r }), (e) => {
      const wait = e instanceof BusyError ? OFFER_AGAIN_MS[i] : undefined;
      if (wait === undefined) put({ phase: "failed", problem: e instanceof Error ? e.message : String(e), full: e instanceof FullError }); else if (alive) timer = setTimeout(() => ask(i + 1), wait);
    });
    put({ phase: "asking" }); ask(0);
    return () => { alive = false; clearTimeout(timer); };
  }, [mint, n]);
  return { offer: offer && offer.mint === mint ? offer.o : null, askAgain: useCallback(() => setN((x) => x + 1), []) };
}

export function useTokenLaunch(ctx: AddonsContext | null, token: TokenResult | null, onOpened?: () => void, store: PendingStore = defaultStore()): TokenLaunch {
  const wallet = useWalletCompat(), me = wallet.publicKey?.toBase58() ?? null;
  const { offer, askAgain } = useOffer(token);
  const [run, setRun] = useOfWallet<{ busy: boolean; stage: TokenStage | null; feed: FeedRead | null; status: string | null; error: string | null; paused: boolean; opened: string | null; plainStake?: boolean; goingOn?: boolean; plain?: boolean; ask?: { choices: TokenChoices; of: Press; made: boolean; unpriced: boolean; finish: boolean } } | null>(me, null);
  const [agreed, setAgreed] = useOfWallet<ReadonlyMap<string, string>>(me, NONE_AGREED);
  const [unfinished, setUnfinished] = useState<{ who: string; list: Unfinished[] } | null>(null);
  const inflight = useOnePress(me), here = useRef(me);
  here.current = me;
  // leaving the page, or another wallet: a launch that is still waiting for its price stops; no wallet prompt opens and nothing signed earlier is sent (lib/engine/press.ts)
  const press = usePress(me);

  const look = useCallback(async () => {
    if (!ctx?.dep.launcher || !ctx.dep.pushFeed || !me) return;
    const list = await unfinishedHere({ ctx, store, creator: new PublicKey(me) }).catch(() => null);
    if (list && here.current === me) setUnfinished({ who: me, list: list.map((x) => ({ record: x.launch.record, market: x.launch.market, mint: x.launch.mint, symbol: x.launch.symbol, unsure: x.unsure, stage: x.state.stage, chose: choicesOf(x.launch), buffered: !!x.state.buffered, locked: !!x.state.locked, taken: !!x.state.taken, lockable: x.state.stage !== "market" || !!x.state.lockReady, leaving: !!x.state.leaving })) });
  }, [ctx, me, store]);
  useEffect(() => { void look(); }, [look]);
  // a launch whose fate is not known is asked about until the chain has settled it: some minutes at most
  const unsure = unfinished?.who === me && unfinished.list.some((x) => x.unsure);
  useEffect(() => { if (!unsure) return; const t = setInterval(() => { if (!document.hidden && !inflight.out()) void look(); }, 10_000); return () => clearInterval(t); }, [unsure, look, inflight]);
  const forget = useCallback((record: string) => { if (!ctx || !me || inflight.out()) return; forgetLaunch({ ctx, store, creator: new PublicKey(me) }, record); void look(); }, [ctx, me, store, look, inflight]);

  const { mutate } = useSWRConfig();
  const launch = useCallback(async (choices: TokenChoices, of: Press) => {
    if (!ctx || !me || !wallet.publicKey || !inflight.take()) return;
    const bound = press(), kept = !of.plainOk && !!of.resume && agreed.get(of.resume) === numbersOf(choices);
    let now: NonNullable<typeof run> = { busy: true, stage: null, feed: null, status: null, error: null, paused: false, opened: null };
    const put = (p: Partial<typeof now>) => { now = { ...now, ...p }; setRun(now); };
    put({ busy: true, stage: "check", feed: null, status: null, error: null, paused: false, opened: null, ask: undefined, goingOn: !!of.plainOk && !!of.resume, plain: !!of.plainOk });
    const stands = (yes: boolean) => { if (!of.resume || (!yes && !agreed.has(of.resume))) return; const m = new Map(agreed); if (yes) m.set(of.resume, numbersOf(choices)); else m.delete(of.resume); setAgreed(m); };
    if (!of.plainOk) countStep("launch_begun"); // the yes to the question is the same launch
    try {
      const deps = bound.deps(wallet, wallet.publicKey), go = (by: Press) => launchTokenFlow({
        ctx, ...deps, store, feed: (mint, quote) => requestFeed(mint, fetch, quote),
        onStatus: (status) => put({ status }), onStage: (stage) => put({ stage, status: null }), onFeed: (feed) => put({ feed }),
      }, { mint: by.mint, symbol: by.symbol, choices, ...(by.resume ? { resume: new PublicKey(by.resume) } : {}), ...(by.another ? { another: true } : {}), ...(by.saidUnlocked ? { saidUnlocked: true } : {}), ...(by.stakeLocked ? { stakeLocked: true } : {}), ...(by.plainOk ? { plainOk: by.plainOk } : {}) });
      const r = await go(of).catch((e: unknown) => { if (!kept || !(e instanceof LockAsk)) throw e; put({ plain: true, goingOn: true }); return go({ ...of, plainOk: e.answer }); });
      stands(false);
      noteLaunched({ market: new PublicKey(r.market), record: new PublicKey(r.record), creator: new PublicKey(me), label: of.symbol, asset: null, price: 0n, margins: TOKEN_TERMS, feed: feedGiven(of.mint) });
      put({ busy: false, stage: null, opened: r.market, plainStake: !!r.plainStake }); onOpened?.();
      countStep("market_made");
      invalidateReads(); await rememberAccount(ctx.conn, ctx.dep.launcher!.program, new PublicKey(r.record)).catch(() => {}); // without it the list finds the market some seconds later
    } catch (e) {
      // a refusal here may follow steps that did move money: only this step is said to have moved none
      const said = e instanceof TokenRefused ? e.message : friendlyRpcError(e).replace(NO_MONEY, "This step moved no money."), x = txFailure(e) ?? txFailure((e as { cause?: unknown } | null)?.cause);
      notePress({ ...x, action: "launch", stage: now.stage ?? "check", msg: said });
      stands((!!of.plainOk || kept) && priceWent(e));
      // the yes goes on with the launch that this press made, where it made one
      const ask = e instanceof LockAsk ? { choices, of: { ...of, ...(e.record ? { resume: e.record } : {}), plainOk: e.answer }, made: e.record !== null, unpriced: e.unpriced, finish: !!of.resume } : undefined;
      put({ busy: false, stage: null, error: said, paused: e instanceof LaunchPaused, ask });
    } finally {
      inflight.free(); invalidateReads();
      void look(); void mutate((k) => Array.isArray(k) && k[0] === "market-limits");
    }
  }, [ctx, me, wallet, store, look, mutate, onOpened, press, inflight, setRun, agreed, setAgreed]);

  const mine = run;
  return {
    offer, askAgain, goingOn: !!mine?.goingOn, plain: !!mine?.busy && !!mine.plain, ask: mine?.ask && !mine.busy ? { symbol: mine.ask.of.symbol, mint: mine.ask.of.mint, choices: mine.ask.choices, unpriced: mine.ask.unpriced, finish: mine.ask.finish, made: mine.ask.made, record: mine.ask.of.resume ?? null, yes: () => void launch(mine.ask!.choices, mine.ask!.of), no: () => { if (!inflight.out()) setRun(null); } } : null, busy: !!mine?.busy, stage: mine?.stage ?? null, feed: mine?.feed ?? null, status: mine?.status ?? null, error: mine?.error ?? null, paused: !!mine?.paused, opened: mine?.opened ?? null, plainStake: !!mine?.plainStake,
    reset: useCallback(() => { if (!inflight.out()) setRun(null); }, [inflight, setRun]), takeBack: useCallback((words: string) => { if (!inflight.out()) setRun({ busy: false, stage: null, feed: null, status: null, error: words, paused: true, opened: null }); }, [inflight, setRun]), agreed, unfinished: unfinished?.who === me ? unfinished.list : [], launch, forget,
  };
}
