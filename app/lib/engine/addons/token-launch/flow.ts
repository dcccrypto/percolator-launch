/**
 * One press: a market on a token, open for trading.
 *   feed     a token without a running price feed gets one: the creator pays its rent (one approval), the server starts it, two of three pushers agree on a price (about half a minute)
 *   accounts, market (with the loss buffer), price, open   signed together in one approval with a wallet that can do that, one by one otherwise (plans.ts says why there are four)
 *            the stake goes into the creator's lock (plans.ts) where the page said so and the chain confirms it at the press (views/programs-now.ts stakeLockThere); a launch that goes on from its
 *            empty accounts gets that ready once more, in a transaction of its own, when it is not. Where it cannot go into the lock, the creator is asked (LockAsk) before it goes in as a plain
 *            deposit; one that is left out goes in by itself later
 * The wait comes before anything else is paid: a page closed in it loses nothing, and the next press finds the feed running. A press on a launch that stopped later reads the
 * chain and goes on from there (state.ts); money already in is never sent again, because each transaction can land only once.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { orUndefined } from "../../within";
import { companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import { stakeLockThere, stillUnlocked } from "../views/programs-now";
import { LOCK_ERRORS } from "../launcher/lock";
import { PlanRefusal } from "../views/lp-withdraw";
import type { FeedOffer, FeedRead, FeedReply } from "@/lib/feeds/client";
import { BusyError, feedIsLive, feedProblem, readFeedAccount, startsTooLow } from "@/lib/feeds/client";
import { EngineRefusal, lookTwice, readAgain, runPlan, type AddonFlowDeps } from "../context";
import { ourCfgs } from "../launcher/reads";
import { TOO_LONG, TooLong, canSignTogether, measured, sendStep, signAndSendFirst, testPlan, type OpenDeps, type SignedBatch } from "../launcher/open";
import { mayStillLand } from "../launcher/flows";
import { invalidateDeduped } from "../../poll";
import { SOL_FLOOR_LAMPORTS } from "@/lib/sol-floor";
import { rentFor, balanceAt } from "../../rent";
import { learnSlotSeconds, slotsToText, slotSecondsKnown } from "../../slot-time";
import { endedFilled, MARKET_CLOSED, MARKET_CLOSED_FILLED, MARKET_ENDED_SIGNED, defaultDials, endedNow, openTradingFlow, planOpen, plainSetupRefusal, readEnableChain, readWalletQuote, waitOpen, type EnableChain, type TradingState } from "../views/enable";
import { BufferSpoilt, planAccounts, planFeedRent, planLockAgain, planMarket, planPrice, planRehearsal, planStake, priceNow, readBuffer, rentsAhead, tokenLaunchEnv, type TokenLaunchEnv } from "./plans";
import type { Transaction } from "@solana/web3.js";
import { atomicSendMayHaveBroadcast, isNotBroadcast, markNotBroadcast, prewarmTxLanding } from "@/lib/tx";
import { isRefusedAfterSigning } from "@/lib/error-text";
import { launchSol, rentPerByte, solUp } from "./cost";
import { capFits, choiceProblems, maxOiFor, TOKEN_TERMS, U, type TokenChoices } from "./terms";
import { askingRent, claimLaunch, dropPending, hasBuffer, dropRent, isFresh, keepAsking, keepPending, keepRent, keysOf, lookedFor, launchKeys, rentUntil, pendingLaunches, readTokenLaunch, stoppedOnChain, relayOf, relaySeedOf, type LaunchKeys, type PendingLaunch, type PendingStore, type TokenLaunchState } from "./state";

export type TokenStage = "check" | "feed" | "market" | "price" | "open" | "ready";
export interface TokenLaunchDeps extends OpenDeps {
  /** ask the registrar: `quote` = only what it would take */
  feed: (mint: string, quote: boolean) => Promise<FeedReply>;
  store: PendingStore;
  onStage?: (s: TokenStage) => void;
  /** what the feed shows while the page waits for its first price */
  onFeed?: (r: FeedRead | null) => void;
  now?: () => number;
}
export interface TokenLaunchArgs { mint: string; symbol: string; choices: TokenChoices; /** finish this one instead of making a new market */ resume?: PublicKey; /** the creator was told of the one that is not open yet and wants another market all the same */ another?: boolean; /** the page showed the words of a vault without the lock */ saidUnlocked?: boolean; /** the page said that the insurance stake goes into the program's lock. Without it none is locked */ stakeLocked?: boolean; /** the creator's yes to `LockAsk` */ plainOk?: PlainOk }
/** "stake without the lock". `finish` and `seen` are what the press that asked had checked by: the yes goes on as that press, not as a new wish */
export interface PlainOk { finish: boolean; seen?: ReadonlySet<string> }
export interface TokenLaunchResult { market: string; record: string; state: TradingState; signatures: string[]; /** the page said that the stake goes into the lock, and it went in as a plain deposit */ plainStake?: true }

/** how long the page waits for the server, and for a first price, before it stops with a launch that can be finished later */
export const FEED_START_MS = 90_000, FIRST_PRICE_MS = 180_000, FEED_LOOK_MS = 750;
export class LaunchPaused extends Error { override name = "LaunchPaused"; }
/** this token cannot have a market (any more): the reasons are sentences for the user */
export class TokenRefused extends Error { override name = "TokenRefused"; constructor(readonly reasons: string[]) { super(reasons.join(" ")); } }
/** what a creator reads of a market that is made and has no price, where they are offered to go on later */
export const unpricedEnd = (): string => (slotSecondsKnown() ? `A market without a price can be closed about ${slotsToText(TOKEN_TERMS.maxStaleness)} after it is made, and then it cannot be finished.`
  : "A market without a price can be closed by anybody after a time, and then it cannot be finished: finish it soon."); // asked each time: the chain's slot time is measured. Counted from the making, as the program does: a Finish can come long after it
/** `unpriced`: this launch has its market, and that has no price yet */
export const askNoLock = (made: boolean, unpriced = false): string => `Your insurance stake cannot go into the program's lock this time. This press sent no USDC. Without the lock the program does not hold your stake; only this site's rule keeps it in.${unpriced ? ` ${unpricedEnd()}` : ""} Stake without the lock, or stop here and ${made ? "finish" : "launch"} later?`;
/** the page had said the lock and the stake cannot go into it: no plain deposit of it is signed for before the creator has answered */
export class LockAsk extends LaunchPaused { override name = "LockAsk"; answer: PlainOk = { finish: false }; constructor(/** the launch to go on with; null = no market was made */ readonly record: string | null, readonly unpriced = false, options?: ErrorOptions) { super(askNoLock(record !== null, unpriced), options); } }
/** an earlier press of this launch was made under the words of the lock, this one was not, and the lock is there */
export const LOCK_UNSEEN = "This page had not read that your insurance stake can go into the lock, so nothing was sent. Press Finish launch again in a moment.";
/** the stake's own step was refused and the wallet does not hold the stake: nothing that is asked about the lock helps there */
export const stakeShort = (): string => `This wallet no longer holds the USDC of your insurance stake, so it did not go in. Your market is there: add the USDC, then press Finish launch. ${unpricedEnd()}`;
/** the same where the chain did not say whether the stake is in */
export const STAKE_UNREAD = (): string => `Your market is there, but it could not be read whether your insurance stake went in. Press Finish launch in a minute: nothing is paid twice. ${unpricedEnd()}`;
export const WALLET_TOO_LONG = "Your wallet makes this transaction too large to send, so it was not sent.";

export const UNKNOWN_FIRST = "Your last launch may still arrive. Wait a minute, then press again.";
export const UNKNOWN_MARKET = "Your market may still arrive. Wait a minute, press Finish launch. Nothing is paid twice.";
export const endedLine = (/** its vault was looked at */ looked = true): string => `This market ended before it opened: without a price it can be closed after ${slotSecondsKnown() ? `about ${slotsToText(TOKEN_TERMS.maxStaleness)}` : "a time"}.${looked ? " None of your USDC is in it." : ""} You can launch a new one.`;
/** started before the terms of a new market changed (its funding would never fade): finished, it would be in no list and take no order */
export const OLD_TERMS = "Older terms: this launch cannot be finished. No USDC went in. You can launch a new one.";
export const OLD_TERMS_BUFFERED = "Older terms: this launch cannot be finished. Withdraw your insurance stake in your portfolio. You can launch a new one.";
export const ENDED_BUFFERED = "This market ended before it opened. Withdraw your insurance stake in your portfolio. You can launch a new one.";
/** a market with an empty insurance fund ends the first time a trader cannot pay: it is not opened without a word */
export const TAKEN = "You took your insurance stake out, so this market is not opened. Nothing was sent. Launch a new one: the price feed is paid.";
const RENT_IN = " The price feed's rent is paid.";
export const OTHER_TAB = "This launch goes on in another tab. No second market was paid for.";
export const ROSE = "The price rose too far for this market's size limit. No USDC went in. Launch a new one: the price feed is paid.";
export const ROSE_BUFFERED = "The price rose too far for this market's size limit. Withdraw your insurance stake in your portfolio. Launch a new one: the price feed is paid.";
export const PRICE_LATE = "No agreed price yet, so no market was made. The price feed is paid: press Launch again in a few minutes.";
export const PRICE_GONE = "The token's price is not fresh right now. Your market is there and nothing more was sent. Press Finish launch in a minute.";
/** the feed is live and its price is under what a market can start on (feeds/client.ts) */
export const TOO_LOW = "The token's price has fallen too low for a new market to start on. No market was made. The price feed is paid: press Launch again when the price is higher.";
export const BUFFER_MADE = "Somebody made this insurance account first. No USDC went in: press Finish launch.";
export const BUFFER_SPOILT = "Somebody put money in this insurance fund first, so it could never earn fees. No USDC was sent; only rent is spent. Launch again: the price feed is paid.";
export const ELSEWHERE = "Started in another browser, stopped before a price. Finish it there, or launch again here: only rent is lost, no USDC.";
export const ELSEWHERE_BUFFERED = "Started in another browser, stopped before a price. Finish it there, or launch again here and withdraw your insurance stake in your portfolio.";
const STOPPED = "Stopped. The price feed is paid: press Launch to go on.", STOPPED_ASKED = "Stopped. Press Launch to go on.";
/** the same three, without what they say to somebody who has no market yet */
const SHORT: Record<string, string> = { [PRICE_LATE]: "No agreed price yet.", [TOO_LOW]: "The token's price is too low for a market to start on.", [STOPPED]: "Stopped.", [STOPPED_ASKED]: "Stopped." };
export const GO_ON_MADE = "Accounts made, no USDC in. Press Finish launch later.";
export const GO_ON_BUFFERED = "Your market and insurance stake are there. Press Finish launch later. Launching again makes a second market and pays again.";
export const GO_ON_MARKET = "Your market is there. Press Finish launch later. Launching again makes a second market and pays again.";
export const REFUSED_MADE = "None of your USDC went into this launch: only the rent of its accounts is spent.";
export const REFUSED_BUFFERED = "Your stake is still in the insurance fund of this launch's market: withdraw it in your portfolio. If the token passes again, Finish launch goes on.";
export const NOT_FINISHED = "You have a market on this token that is not open yet, and your money is in it. Press Finish launch to go on with it. Nothing new was sent.";
/** the same to somebody who pressed Finish launch on another one of this token: both have a button of that name */
export const OTHER_FIRST = "Your other launch of this token has your money in it. Finish that one first, or withdraw its stake in your portfolio. Nothing new was sent.";
/** a launch that has only its accounts, and the token's market was opened meanwhile */
export const SECOND_BY_FINISH = "You have an open market on this token. Finishing makes a second one and pays again. For that, press Finish launch again.";
/** the same, found on the chain and not among this browser's notes: there is no Finish launch here, and the next press is the yes (LaunchTokenPanel) */
export const OPEN_ELSEWHERE = "You have an unopened market on this token, with your money in it, from another browser. Finish it there, or withdraw your stake in your portfolio. For a second one, press Launch again.";
export const OPEN_UNTOLD = "You have an unopened market with your money in it, maybe on this token. Finish it where you started, or withdraw your stake in your portfolio. To launch anyway, press Launch again.";
/** the same to somebody who pressed Finish launch on one that has only its accounts: it can be of another token, so the next press goes on */
export const UNTOLD_BY_FINISH = "You have another unopened market with your money in it, from another browser, maybe on this token. Finishing this one pays for a market of its own. For that, press Finish launch again.";
export const JUST_OPENED = "Your market on this token just opened elsewhere. No second one was paid for. For another, press Launch again.";
export const UNCHECKED = "Your other markets could not be checked, so no market was paid for. Press Launch again.";
/** the same said to somebody who pressed Finish launch: that is the button to press again */
export const byFinish = (text: string): string => text.replace("press Launch again", "press Finish launch again").replace("Press Launch again", "Press Finish launch again");
/** after one of these the next Finish launch of the same launch is the yes (LaunchTokenPanel) */
export const FINISH_AGAIN = (): string[] => [byFinish(OPEN_ELSEWHERE), byFinish(inLock(OPEN_ELSEWHERE)), byFinish(JUST_OPENED), SECOND_BY_FINISH, UNTOLD_BY_FINISH];
/** Each of the sentences above that sends a creator to their portfolio for their stake, for a stake in a lock: it stays there until that market has ended. None of these markets has a pool, so no notice can free it sooner */
export const inLock = (text: string): string => text
  .replace(/, or withdraw (your|its) stake in your portfolio/, ": $1 stake is locked in it").replace(", or launch again here and withdraw your insurance stake in your portfolio", ", or launch again here: your insurance stake can be withdrawn once that market has ended and is settled")
  .replace(/((?:W|w)ithdraw (?:your insurance stake|it) in your portfolio)\./, "$1 once that market has ended and is settled.");
const stakeIn = (st: Pick<TokenLaunchState, "locked"> | null | undefined, text: string): string => (st?.locked ? inLock(text) : text);
/** said after endedFilled of the insurance stake: one in a lock stays until the market has ended and is settled */
const stakeAfter = (locked?: boolean): string => (locked ? " Your insurance stake can be withdrawn once this market has ended and is settled." : " Withdraw your insurance stake in your portfolio too.");
/** the refusals a creator can meet in the price step, in plain words */
const PLAIN: Record<number, string> = {
  983: ROSE, 300: PRICE_GONE, 965: PRICE_GONE, 973: PRICE_GONE, 301: "The price servers disagree by too much right now. Nothing more was sent. Press Finish launch again in a minute.",
  108: "Not enough USDC or SOL in this wallet. Nothing more was sent. Add some, then press again.",
};

const sleepOf = (d: TokenLaunchDeps) => d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
const offer = (r: FeedReply): FeedOffer => { if (r.status === "refused") throw new TokenRefused(r.reasons); return r; };
const BLOCKS = 150, LOOK_ALIVE_MS = 20_000;
/** launches in flight are written down under the launcher config of now; what is there already, under an earlier one too, is changed and dropped where it stands */
const bookOf = (d: Pick<TokenLaunchDeps, "ctx">): PublicKey[] => [d.ctx.dep.launcher!.cfg, ...(d.ctx.dep.launcher!.older ?? [])];
/** the notes of this browser about launches on this dex, those of before a new launcher config included */
const notesOf = async (d: Pick<TokenLaunchDeps, "ctx" | "store">, creator: PublicKey): Promise<PendingLaunch[]> => pendingLaunches(d.store, await ourCfgs(d.ctx), creator);
/** the last block that can take in what is signed from now on */
const lastBlock = async (conn: TokenLaunchDeps["ctx"]["conn"]): Promise<number> => (typeof conn.getLatestBlockhash === "function" ? (await conn.getLatestBlockhash("confirmed")).lastValidBlockHeight : (await conn.getBlockHeight("confirmed")) + BLOCKS);
/** Runs `f` (an approval), and keeps writing down until when what it sends could land. So a note has an end also when the page is closed in the middle; the room is for a page in the background, whose timers sleep */
async function whileOpen<T>(conn: TokenLaunchDeps["ctx"]["conn"], write: (until: number) => void, f: () => Promise<T>): Promise<T> {
  let on = true; const tick = () => void lastBlock(conn).then((b) => { if (on) write(b + BLOCKS); }, () => {}), t = setInterval(tick, LOOK_ALIVE_MS); (t as { unref?: () => void }).unref?.(); tick();
  try { return await f(); } finally { on = false; clearInterval(t); }
}
/** a note without an end (its page was gone before the first look): nothing signed there is newer than now */
async function endOf(d: Pick<TokenLaunchDeps, "ctx" | "store">, creator: PublicKey, p: PendingLaunch): Promise<number> {
  if (p.until !== null) return p.until;
  const until = (await lastBlock(d.ctx.conn)) + BLOCKS; keepPending(d.store, bookOf(d), creator, { ...p, until }); return until;
}
/** the creator does not want to wait for a launch whose fate is not known: it is forgotten here. Should it land after all, its market ends by itself, and only its rent is spent */
export const forgetLaunch = (d: Pick<TokenLaunchDeps, "ctx" | "store"> & { creator: PublicKey }, record: string): void => dropPending(d.store, bookOf(d), d.creator, record);

const receiptOf = (p: PendingLaunch | null | undefined): PublicKey | undefined => (p ? keysOf(p)?.receipt.publicKey : undefined);
/**
 * The feed step of a launch that is on the chain already. Whatever stops it there (price servers that are silent, a full hour, a token that no longer passes), the sentence says what is on
 * the chain and how it goes on, never what somebody without a market would do: a second launch pays everything again.
 * `asks` = only the server is asked in it, so every error is its answer; otherwise the wallet's own no and a transaction that failed are said as everywhere.
 */
async function goingOn<T>(st: TokenLaunchState, asks: boolean, f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) {
    if (st.stage === "none" || !(e instanceof Error)) throw e;
    const made = st.stage === "made";
    if (e instanceof TokenRefused) throw new TokenRefused([...e.reasons, ...(made ? [REFUSED_MADE] : st.buffered ? [stakeIn(st, REFUSED_BUFFERED)] : [])]);
    if (!asks && !(e instanceof LaunchPaused)) throw e;
    throw new LaunchPaused(`${SHORT[e.message] ?? e.message} ${made ? GO_ON_MADE : st.buffered ? GO_ON_BUFFERED : GO_ON_MARKET}`, { cause: e });
  }
}

/** did a first transaction whose fate is unknown land? "gone" only when the chain is past the last block that could include it and the record is still not there */
async function settle(d: TokenLaunchDeps, p: PendingLaunch): Promise<TokenLaunchState | "gone" | "unknown"> {
  const height = await d.ctx.conn.getBlockHeight("finalized"), st = await readTokenLaunch(d.ctx, d.wallet.publicKey, new PublicKey(p.record), receiptOf(p));
  if (st.stage !== "none") return st;
  return height > (await endOf(d, d.wallet.publicKey, p)) ? "gone" : "unknown";
}

/** no launch in this browser's notes is in the way. Money of theirs is in a market on this very token: a second one is made only by somebody who was told (another tab, or a list that is not read yet, tells nobody) */
async function noneStopped(d: TokenLaunchDeps, a: TokenLaunchArgs, /** this press has sent the feed's rent */ paid = false, finish = false): Promise<void> {
  const creator = d.wallet.publicKey, rent = paid ? RENT_IN : "", says = finish ? OTHER_FIRST : NOT_FINISHED;
  for (const p of await notesOf(d, creator)) {
    const was = await settle(d, p); if (was === "unknown") throw new LaunchPaused(UNKNOWN_FIRST + rent);
    if (typeof was === "object" && (!a.another || finish) && p.mint === a.mint && was.buffered && !was.taken && !was.oldTerms && was.stage !== "closed" && !(was.stage === "priced" && (await readEnableChain(d.ctx, was.market!, creator)).stage !== "no-risk")) throw new LaunchPaused(stakeIn(was, paid ? says.replace("Nothing new was sent.", "No second market was paid for.") + rent : says));
  }
}
/** the same from the chain, for what the notes of this browser do not know. `finish`: the press goes on with a launch whose accounts are there. A market without a price does not say its token: with this wallet's money in it, it stops that press once, and the next one is the yes. `feed`: this token's. `paid`: this press has sent the feed's rent. Returns this wallet's open markets on the token; `before`: those at the press, and one that is new since then came from another tab, whose press was the same wish */
async function noneStoppedThere(d: TokenLaunchDeps, a: TokenLaunchArgs, feed: PublicKey, paid: boolean, finish: boolean, before?: ReadonlySet<string>): Promise<Set<string>> {
  const open = new Set<string>(); if (a.another) return open;
  const made = finish || !!a.resume, say = made ? byFinish : (text: string) => text; // a yes to `LockAsk` has a launch to finish, whatever the press that asked was
  const creator = d.wallet.publicKey, rent = paid ? RENT_IN : "";
  let untold = false, inLocks = true;
  try {
    const noted = new Set((await notesOf(d, creator)).map((p) => p.record));
    for (const st of await stoppedOnChain(d.ctx, creator)) {
      const known = noted.has(st.record.toBase58());
      if (!st.feed) { if (!known && (!finish || (await hasBuffer(d.ctx, creator, st.market!)))) { untold = true; inLocks &&= !!st.locked; } }
      else if (st.feed.equals(feed)) {
        if ((await readEnableChain(d.ctx, st.market!, creator)).stage !== "no-risk") open.add(st.market!.toBase58()); else if (!known && await hasBuffer(d.ctx, creator, st.market!)) throw new LaunchPaused(say(stakeIn(st, OPEN_ELSEWHERE)) + rent);
      }
    }
    if (finish && !before && open.size) throw new LaunchPaused(SECOND_BY_FINISH);
    if (before && [...open].some((m) => !before.has(m))) throw new LaunchPaused(say(JUST_OPENED) + rent);
  } catch (e) {
    if (e instanceof LaunchPaused) throw e;
    throw new LaunchPaused(say(UNCHECKED) + rent, { cause: e });
  }
  if (untold) throw new LaunchPaused((made ? UNTOLD_BY_FINISH : stakeIn({ locked: inLocks }, OPEN_UNTOLD)) + rent);
  return open;
}

/**
 * launches of this wallet that this browser started and that are not open, newest first; the ones that never reached the chain are forgotten. `only`: for a page that only lists, no note is written or
 * dropped: the note has the only keys to finish that launch
 */
export async function unfinishedHere(d: Pick<TokenLaunchDeps, "ctx" | "store" | "now"> & { creator: PublicKey }, only = false): Promise<{ launch: PendingLaunch; state: TokenLaunchState; unsure: boolean }[]> {
  const out: { launch: PendingLaunch; state: TokenLaunchState; unsure: boolean }[] = [];
  for (const launch of await notesOf(d, d.creator)) {
    const height = only ? 0 : await d.ctx.conn.getBlockHeight("finalized"), state = await readTokenLaunch(d.ctx, d.creator, new PublicKey(launch.record), receiptOf(launch));
    const open = state.stage === "priced" && (await readEnableChain(d.ctx, state.market!, d.creator)).stage !== "no-risk";
    // an ended market in which the creator's stake still is keeps its note: it is what names it
    // where this answer has no market at the record's address the note is kept for a while (state.ts lookedFor): a node that is behind answers the same, and the note has the only keys
    // (a page that only lists says that the market was seen, where the note waits for that, and nothing else)
    if (state.stage !== "none" && !(only && state.missing)) lookedFor(d.store, bookOf(d), d.creator, launch, !!state.missing && !state.buffered, (d.now ?? Date.now)());
    if (open || state.stage === "closed" || (!only && state.stage === "none" && height > (await endOf(d, d.creator, launch)))) { if (!only && !(state.stage === "closed" && (state.buffered || state.missing))) dropPending(d.store, bookOf(d), d.creator, launch.record); }
    else out.push({ launch, state, unsure: state.stage === "none" });
  }
  return out;
}

const STAKING = "Putting your stake into the insurance fund…", READYING = "Getting your stake ready…";
interface Made { record: PublicKey; market: PublicKey; relay: Keypair; signatures: string[]; /** the steps after it, signed in the same approval */ batch?: SignedBatch; /** the transaction that made the market is known to be in */ sure: boolean; /** the stake went into the lock with it */ locked: boolean }
/** the wallet holds less USDC than the stake (a read that fails does not say so) */
const noStake = (d: TokenLaunchDeps, amount: bigint): Promise<boolean> => readWalletQuote(d.ctx, d.wallet.publicKey).then((usdc) => usdc < amount, () => false);
/**
 * After the stake's own step was stopped by `e`: the launch as the chain shows it, null where it does not answer. "It did not go in" is said only after a good look: the wallet can hold less than the stake because
 * another tab has just put it in, and the node that is asked first can be silent or behind. So where the wallet is short the chain is looked at once more, and where it does not answer that is what is said
 */
async function stakeStopped(d: TokenLaunchDeps, look: () => Promise<TokenLaunchState>, e: unknown, amount: bigint): Promise<TokenLaunchState | null> {
  const now = await look().catch(() => null);
  if (now?.buffered || !(e instanceof EngineRefusal) || !(await noStake(d, amount))) return now;
  await sleepOf(d)(STAKE_LOOK_MS); invalidateDeduped();
  const then = await readAgain(d, look).catch(() => null);
  if (then?.buffered) return then;
  throw new LaunchPaused(then ? stakeShort() : STAKE_UNREAD(), { cause: e });
}
const STAKE_LOOK_MS = 1_500;
const lockRefused = (e: unknown): boolean => e instanceof EngineRefusal && e.code !== null && e.code in LOCK_ERRORS, tooLong = (e: unknown): boolean => TOO_LONG.test(e instanceof Error ? e.message : "");
/**
 * The market with its loss buffer: its empty accounts first, then everything that makes it a market in one transaction. `from`: a launch whose accounts are there already. `apart`: the stake has a transaction of its own after it. `again`: the lock was made ready once more already.
 * `looks`: the last questions before money goes out. What the transactions are made of is read beside them: nothing is signed, sent or written down until they have passed, and their no ends those reads too.
 */
async function createMarket(d: TokenLaunchDeps, env: TokenLaunchEnv, a: TokenLaunchArgs, feed: PublicKey, maxOi: bigint, openPlan: (market: PublicKey, record: PublicKey, relay: PublicKey, feed: PublicKey) => Promise<EnginePlan>, from: Keypair | null, { apart = false, again = false, looks }: { apart?: boolean; again?: boolean; looks?: () => Promise<void> } = {}): Promise<Made> {
  const { conn } = d.ctx, creator = d.wallet.publicKey, relay = from ?? Keypair.generate(), keys: LaunchKeys = launchKeys(relay), record = keys.record.publicKey, market = keys.market.publicKey;
  const note: PendingLaunch = { record: record.toBase58(), market: market.toBase58(), mint: a.mint, symbol: a.symbol, relay: relaySeedOf(relay), at: (d.now ?? Date.now)(), until: null,
    chose: { spreadBps: `${a.choices.spreadBps}`, lpAmount: `${a.choices.lpAmount}`, bufAmount: `${a.choices.bufAmount}`, ...(a.choices.maxLevX100 === undefined ? {} : { maxLevX100: `${a.choices.maxLevX100}` }) }, ...(a.stakeLocked ? { saidLocked: true as const } : {}) };
  const together = canSignTogether(d.wallet), what = { creator, keys, relay: relay.publicKey, maxOi }, marketPlan = () => planMarket(d.ctx, env, { ...what, bufAmount: a.choices.bufAmount, apart });
  /** what comes before the market's transaction: its empty accounts, or in a launch that has them, its lock where that is not ready */ const lock = env.lock, ahead = (): Promise<EnginePlan | null> => (!from ? planAccounts(d.ctx, env, { creator, keys, bufAmount: a.choices.bufAmount }) : lock ? planLockAgain(d.ctx, { ...env, lock }, { creator, market, amount: a.choices.bufAmount }) : Promise.resolve(null));
  let no = false;
  const built = readAgain({ sleep: d.sleep, stopped: () => no || !!d.stopped?.(), onStatus: (s) => { if (!no) d.onStatus?.(s); } }, () => Promise.all([
    Promise.all([ahead(), marketPlan(), apart ? planStake(env, { creator, keys, bufAmount: a.choices.bufAmount }) : null, ...(together ? [planPrice(d.ctx, env, { creator, relay, market, feed }), openPlan(market, record, relay.publicKey, feed)] : [])]),
    from ? undefined : planRehearsal(d.ctx, env, what),
  ]));
  built.catch(() => {}); // awaited below; where `looks` say no, theirs is the word
  try { await looks?.(); } catch (e) { no = true; throw e; }
  const [all, test] = await built, plans = all.filter((p): p is EnginePlan => p !== null), at = all[0] ? 1 : 0;
  let batch: SignedBatch | undefined; const signatures: string[] = [], done = (sure: boolean): Made => ({ record, market, relay, signatures, batch, sure, locked: !!lock });
  /** once more from the accounts that are there: with the stake after the market, or with the lock made ready again */
  const once_ = async (how: { apart?: boolean; again?: boolean }): Promise<Made> => { const m = await createMarket(d, env, a, feed, maxOi, openPlan, relay, how); return { ...m, signatures: [...signatures, ...m.signatures] }; };
  /**
   * What may still fit after `e` said that a step is too long. `start`: the plan the signing began with; `inHand`: it was that one step. The lock makes longer what is before the market (the accounts,
   * or getting the lock ready), the market and the stake after it. The price and the opening it does not: where the step is known to be one of those, null, and the wallet is not asked again
   */
  const shorter = (e: unknown, start: number, inHand: boolean): "apart" | "unlocked" | null => {
    if (!lock || !tooLong(e)) return null;
    const steps = e instanceof TooLong && e.steps ? e.steps.map((i) => start + i) : inHand ? [start] : null;
    if (!steps) return apart ? "unlocked" : "apart"; // which step is not known
    if (steps.some((i) => i > at + (apart ? 1 : 0))) return null;
    if (steps.some((i) => i < at)) return "unlocked";
    return !steps.includes(at) ? "unlocked" : apart ? null : "apart";
  };
  /** sends plan `i`; a wallet that can sign several together signs all that come after it as well */
  const from_ = (i: number): AddonFlowDeps["sender"] => (together ? signAndSendFirst(d, plans.slice(i + 1), (b) => { batch = b; }, i === 0 ? test : undefined) : d.sender);
  if (!from) {
    // written down BEFORE the wallet opens: a page closed while the transaction is on its way must not make a second market
    keepPending(d.store, bookOf(d), creator, note);
    try {
      signatures.push((await whileOpen(conn, (until) => keepPending(d.store, bookOf(d), creator, { ...note, until }), () => runPlan({ ...d, sender: from_(0) }, "Creating the market…", async () => { if (!together && test) await testPlan(d, test); return plans[0]!; }))).signature);
    } catch (e) {
      if (mayStillLand(e)) {
        // any block hash it was signed with ends no later than one read now
        const until = await conn.getLatestBlockhash("confirmed").then((b) => b.lastValidBlockHeight, () => null);
        keepPending(d.store, bookOf(d), creator, { ...note, until });
        if (typeof (await settle(d, { ...note, until }).catch(() => "unknown")) === "string") throw new LaunchPaused(UNKNOWN_FIRST, { cause: e });
      } else {
        // "the network did not take it" is a node's word after the wallet has signed: the note, and the only keys to the accounts in it, stays until the chain is past the last block that could take it in
        if (isRefusedAfterSigning(e)) { keepPending(d.store, bookOf(d), creator, { ...note, until: await lastBlock(conn).catch(() => null) }); throw e; }
        // a refusal says that nothing left, and it can be wrong (the wallet sent it too). The note has the only keys to the accounts, so the chain is asked before it goes: they are there, and the launch goes on
        const there = isNotBroadcast(e) ? false : await readTokenLaunch(d.ctx, creator, record, keys.receipt.publicKey).then((s) => s.stage !== "none", () => null);
        if (there === null) { keepPending(d.store, bookOf(d), creator, { ...note, until: await lastBlock(conn).catch(() => null) }); throw e; }
        if (!there) {
          dropPending(d.store, bookOf(d), creator, note.record);
          // a wallet that signs all at once can refuse for one that comes later in the batch, and then nothing has left: the launch starts again as the market step goes on below, with the stake after the market. Where only leaving out the lock can help, that is asked
          const how = shorter(e, 0, !together);
          if (how === "apart") return createMarket(d, env, a, feed, maxOi, openPlan, null, { apart: true, again });
          if (how) throw new LockAsk(null, false, { cause: e });
          throw e;
        }
      }
    }
  }
  // it may be sent any number of times and moves nothing: an answer that is lost costs one more press
  if (from && at) try { signatures.push((await runPlan({ ...d, sender: from_(0) }, READYING, async () => plans[0]!)).signature); } catch (e) {
    if (mayStillLand(e)) throw new LaunchPaused(UNKNOWN_MARKET, { cause: e });
    const how = e instanceof EngineRefusal ? "unlocked" : shorter(e, 0, !together);
    if (how === "apart") return once_({ apart: true });
    if (how) throw new LockAsk(record.toBase58(), false, { cause: e });
    throw e;
  }
  // From here on the launch can be finished whatever happens: its accounts are there, and only this browser has their keys. The market and the buffer go into them once: a second time they are not empty
  try {
    signatures.push(batch ? await sendStep(d, batch, 1, "Creating the market and its insurance fund…") : (await runPlan({ ...d, sender: from_(at) }, "Creating the market and its insurance fund…", async () => plans[at]!)).signature);
  } catch (e) {
    const now = await readTokenLaunch(d.ctx, creator, record, keys.receipt.publicKey).catch(() => null); // another tab may have done this very step: the chain says so
    if (now && now.stage !== "none" && now.stage !== "made") return done(false);
    if (mayStillLand(e)) throw new LaunchPaused(UNKNOWN_MARKET, { cause: e });
    // nothing of it went in. Some wallets add to what they sign, and the lock leaves 22 bytes: then the stake goes after the market. Where the lock itself says no, the creator is asked
    if (lock && lockRefused(e)) throw new LockAsk(record.toBase58(), false, { cause: e });
    const how = shorter(e, batch ? 1 : at, !together || !!batch);
    if (how === "apart") return once_({ apart: true, again });
    if (how) throw new LockAsk(record.toBase58(), false, { cause: e });
    // a token account has one permission: another page's approval since took the lock's place, and it is asked for once more
    if (lock && !again && e instanceof EngineRefusal && (await planLockAgain(d.ctx, { ...env, lock }, { creator, market, amount: a.choices.bufAmount }).catch(() => null))) return once_({ apart, again: true });
    return plain(e, false);
  }
  if (apart) try { signatures.push(batch ? await sendStep(d, batch, at + 1, STAKING) : (await runPlan(d, STAKING, async () => plans[at + 1]!)).signature); } catch (e) {
    batch = undefined; // what was signed for after the stake is not sent without it
    const now = await stakeStopped(d, () => readTokenLaunch(d.ctx, creator, record, keys.receipt.publicKey), e, a.choices.bufAmount);
    if (now?.buffered || e instanceof EngineRefusal || tooLong(e)) return done(false); // in already, refused or too long: the chain then shows a market without its stake, and the creator is asked before that goes in with the price
    if (mayStillLand(e)) throw new LaunchPaused(UNKNOWN_MARKET, { cause: e });
    throw e;
  }
  return done(true);
}

/**
 * The stake of a market that was made without it, into the lock that was made for it, before the market gets its price: one approval. It is sent only once the price fits, because a stake in a lock does not come back
 * when the market can not be opened. Refused, or too long: the state stays, and the caller asks before the stake goes in with the price as a plain deposit
 */
async function stakeLate(d: TokenLaunchDeps, env: TokenLaunchEnv & { lock: NonNullable<TokenLaunchEnv["lock"]> }, a: TokenLaunchArgs, st: TokenLaunchState, of: { record: PublicKey; relay: Keypair }, signatures: string[]): Promise<TokenLaunchState> {
  const creator = d.wallet.publicKey, market = st.market!, keys = launchKeys(of.relay), bufAmount = a.choices.bufAmount;
  try {
    const ready = await readAgain(d, () => planLockAgain(d.ctx, env, { creator, market, amount: bufAmount })), stake = planStake(env, { creator, keys, bufAmount });
    signatures.push((await runPlan(d, STAKING, async () => ({ ...stake, instructions: [...(ready?.instructions ?? []), ...stake.instructions] }))).signature);
    return { ...st, buffered: true, locked: true };
  } catch (e) {
    const now = await stakeStopped(d, () => readTokenLaunch(d.ctx, creator, of.record, keys.receipt.publicKey), e, bufAmount);
    if (now?.buffered) return now;
    if (mayStillLand(e)) throw new LaunchPaused(UNKNOWN_MARKET, { cause: e });
    if (e instanceof EngineRefusal || tooLong(e)) return st;
    throw e;
  }
}

/** the feed is there and pushed: asks the registrar until it says so. The rent it waits for can take a moment to show on the server's node */
async function startFeed(d: TokenLaunchDeps, mint: string, paid: boolean): Promise<FeedOffer> {
  const end = (d.now ?? Date.now)() + FEED_START_MS, sleep = sleepOf(d);
  for (let wait = 1_500; ; wait = Math.min(wait * 2, 10_000)) {
    let why: unknown;
    try { const o = offer(await d.feed(mint, false)); if (o.status !== "unfunded") return o; why = new Error("The price feed's rent has not arrived yet."); } catch (e) {
      if (!(e instanceof BusyError)) throw e instanceof TokenRefused ? e : new LaunchPaused(`${e instanceof Error ? e.message : String(e)}${paid ? " The price feed's rent is paid and stays paid." : ""}`, { cause: e });
      why = e;
    }
    if (d.stopped?.()) throw new LaunchPaused(STOPPED);
    if ((d.now ?? Date.now)() + wait > end) throw new LaunchPaused(`${(why as Error).message} Press again in a few minutes: what is paid already counts.`, { cause: why });
    await sleep(wait);
  }
}

/** one look: the feed's price of now, null when it has none that is live. A read that fails is no "yes" */
async function livePrice(d: Pick<TokenLaunchDeps, "ctx">, feed: PublicKey, program: PublicKey): Promise<FeedRead | null> {
  try {
    const [info, slot] = await Promise.all([d.ctx.conn.getAccountInfo(feed, "confirmed"), d.ctx.conn.getSlot("confirmed")]);
    const r = info && info.owner.equals(program) ? readFeedAccount(info.data, BigInt(slot)) : null; return feedIsLive(r, BigInt(slot)) ? r : null;
  } catch { return null; }
}
/** until two of three pushers agree and the program has a price a market can start on */
export async function waitForPrice(d: Pick<TokenLaunchDeps, "ctx" | "sleep" | "stopped" | "onFeed" | "now">, feed: PublicKey, program: PublicKey): Promise<FeedRead> {
  const end = (d.now ?? Date.now)() + FIRST_PRICE_MS, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let last: string | null = null; ;) {
    try {
      invalidateDeduped(); // the page shares equal reads for 2 s: this one is looked at more often. The page's long-kept scans stay
      const [info, slot] = await Promise.all([d.ctx.conn.getAccountInfo(feed, "confirmed"), d.ctx.conn.getSlot("confirmed")]);
      const r = info && info.owner.equals(program) ? readFeedAccount(info.data, BigInt(slot)) : null;
      d.onFeed?.(r);
      if (r && feedIsLive(r, BigInt(slot))) return r;
      last = feedProblem(r, BigInt(slot));
    } catch { /* the network is busy: look again */ }
    if (d.stopped?.()) throw new LaunchPaused(STOPPED);
    if ((d.now ?? Date.now)() > end) throw new LaunchPaused(PRICE_LATE, { cause: last });
    await sleep(FEED_LOOK_MS);
  }
}

/** `first` for the first call, a new reading for every other */
const once = <T>(first: Promise<T> | undefined, read: () => Promise<T>) => { let f = first; return () => { const x = f; f = undefined; return x ?? read(); }; };
const plain = (e: unknown, buffered: boolean, st?: TokenLaunchState): never => { if (e instanceof BufferSpoilt) throw new Error(BUFFER_SPOILT, { cause: e }); throw e instanceof EngineRefusal && e.code !== null && PLAIN[e.code] ? new LaunchPaused(buffered && e.code === 983 ? stakeIn(st, ROSE_BUFFERED) : PLAIN[e.code], { cause: e }) : e; };
/** the price that goes in with the money is not there any more */
const noPrice = (e: unknown): boolean => e instanceof EngineRefusal && [300, 301, 965, 973].includes(e.code ?? 0);

/** `e` stopped a press for the price alone: the price that goes in with the money was gone, or none came. A yes to `LockAsk` outlives that for the same launch (useTokenLaunch) */
export const priceWent = (e: unknown): boolean => { for (let x = e instanceof LaunchPaused ? e as unknown : null; x instanceof Error; x = x.cause) if (noPrice(x) || x.message === PRICE_LATE || x.message === TOO_LOW) return true; return false; };

/** `plain`, once the market is there: 973 is the relay's word for a feed that was stopped by hand, and also for a live price that a market without any cannot start on. The feed says which */
async function whyNoPrice(d: Pick<TokenLaunchDeps, "ctx">, feed: PublicKey, program: PublicKey, e: unknown, buffered: boolean, st?: TokenLaunchState): Promise<never> {
  if (e instanceof EngineRefusal && e.code === 973) { invalidateDeduped(); const r = await livePrice(d, feed, program); if (r && startsTooLow(r)) throw new LaunchPaused(`${SHORT[TOO_LOW]} ${buffered ? GO_ON_BUFFERED : GO_ON_MARKET}`, { cause: e }); }
  return plain(e, buffered, st);
}
/** a feed that is ready, and has a price that a market can start on: asked before a market or a stake is paid for */
const toStart = async <T extends { read: FeedRead }>(f: Promise<T>): Promise<T> => { const got = await f; if (startsTooLow(got.read)) throw new LaunchPaused(TOO_LOW); return got; };

const ASK_AGAIN_MS = 2_000, ASK_OLD_MS = 6_000, LOOK_MS = 1_000, LOOK_SERVER_MS = 10_000;
export const ASKED_ELSEWHERE = "Your wallet asks for this in another window of this browser. Answer it there.";
/**
 * The rent of the price feed, paid once. Two notes say where it stands, for another tab and after a reload: while the wallet asks, a word that has to be repeated and is old after some
 * seconds without that (a page that was reloaded in front of an open wallet window left nothing on its way); from the signature on, the block after which it can no longer land.
 * A payment that may still land is not sent again: the server looks at the feed's address until the rent is there.
 * Somebody else may launch the same token, or another tab may have finished while this one slept: the server is asked again after every wait and, with a wallet that signs before
 * it sends, between the signature and the sending. What is signed is then thrown away.
 * Returns whether this press has sent it, also when it is not known yet if it landed.
 */
async function payRent(d: TokenLaunchDeps, mint: string, feed: PublicKey, lamports: number, signatures: string[]): Promise<boolean> {
  const now = d.now ?? Date.now, { conn } = d.ctx;
  let height = 0;
  /** the rent is there now, or the feed itself. A server that does not answer says nothing; one that refuses stops the payment */
  const there = async (): Promise<boolean> => {
    let o: FeedOffer; try { o = offer(await d.feed(mint, true)); } catch (e) { if (e instanceof BusyError) return false; throw e; }
    return o.status !== "unfunded" || o.lamports <= 0;
  };
  /** what the notes say: it is paid, or another tab's wallet asks. null = free to pay */
  const taken = (): "paid" | "asked" | null => { const until = rentUntil(d.store, feed), asked = askingRent(d.store, feed); return until !== null && height <= until ? "paid" : asked !== null && isFresh(asked, now(), ASK_OLD_MS) ? "asked" : null; };
  for (let looked: number | null = null; ;) {
    height = await conn.getBlockHeight("finalized"); let is = taken();
    // the notes are free to read, the server is not: it is asked before paying after a wait, and once in a while in it (then an answer that says nothing does not end the wait)
    if (looked !== null && (is === null || (is === "asked" && now() - looked >= LOOK_SERVER_MS))) {
      looked = now();
      if (await there().catch((e) => { if (is === "asked" && !(e instanceof TokenRefused)) return false; throw e; })) return false;
      is = taken(); // another tab that waited too may have been faster
    }
    if (is === "paid") return false;
    if (is === null) { keepAsking(d.store, feed, now()); break; } // at once: another tab may be here at this very moment
    looked ??= now();
    if (d.stopped?.()) throw new LaunchPaused(STOPPED_ASKED); // another tab's wallet is still asked for the rent: nothing is paid
    d.onStatus?.(ASKED_ELSEWHERE);
    await sleepOf(d)(LOOK_MS);
  }
  let over = false, signedOnce = false, paidMeanwhile = false;
  const beat = setInterval(() => { if (!signedOnce && !over) keepAsking(d.store, feed, now()); }, ASK_AGAIN_MS); (beat as { unref?: () => void }).unref?.();
  /** what is signed now can land until its block hash ends; kept first for as long as can be, then exactly */
  const signed = async () => { signedOnce = true; keepRent(d.store, feed, height + 3 * BLOCKS); const b = await lastBlock(conn).catch(() => null); if (!over && b !== null) keepRent(d.store, feed, b + BLOCKS); };
  const w = d.wallet, marks = <T,>(f: ((tx: Transaction) => Promise<T>) | undefined, sends: boolean) => f && (async (tx: Transaction) => {
    let r: T; try { r = await f.call(w, tx); void signed(); } catch (e) { if (sends && !isNotBroadcast(e) && atomicSendMayHaveBroadcast(e)) void signed(); throw e; }
    if (!sends && (await there().catch((e) => { throw markNotBroadcast(e); }))) { paidMeanwhile = true; throw markNotBroadcast(new Error("The price feed's rent is there already.")); }
    return r;
  });
  const wallet = { ...w, publicKey: w.publicKey, ...(w.signTransaction ? { signTransaction: marks(w.signTransaction, false) } : {}), ...(w.signAndSendTransaction ? { signAndSendTransaction: marks(w.signAndSendTransaction, true) } : {}) } as typeof w;
  try { signatures.push((await runPlan({ ...d, wallet }, "Paying for the price feed…", async () => planFeedRent(w.publicKey, feed, lamports))).signature); }
  catch (e) { if (paidMeanwhile) { over = true; dropRent(d.store, feed); return false; } if (!mayStillLand(e)) { over = true; dropRent(d.store, feed); throw e; } await signed(); }
  finally { over = true; clearInterval(beat); }
  return true;
}

/** What the server asks for a feed account is what the network asks for one, or less when something is there already. The address and the amount are both the server's word, and the wallet signs a plain transfer: more than twice that rent is never signed. Twice, because this page may not have been able to read the network's rate and then counts with a lower one */
async function notTooMuch(d: TokenLaunchDeps, lamports: number): Promise<void> {
  if (!Number.isSafeInteger(lamports) || lamports > 2 * (await rentFor(d.ctx.conn, companions.pushFeed.FEED_SIZE))) throw new Error(RENT_TOO_MUCH);
}
export const RENT_TOO_MUCH = "The token service asks for more than a price feed costs. Nothing was sent. Reload the page and try again later.";
/** a running feed for this token, with a price a market can start on. Pays the rent when `o` says it is missing. `there`: the market is made already, its cap with it, so a feed that runs is all it needs: the server is not asked for the token once more */
async function readyFeed(d: TokenLaunchDeps, env: TokenLaunchEnv, mint: string, o: FeedOffer, signatures: string[], there = false): Promise<{ offer: FeedOffer; read: FeedRead; /** this press has sent the feed's rent */ paid: boolean }> {
  let paid = false;
  if (o.status === "unfunded" && o.lamports > 0) { await notTooMuch(d, o.lamports); paid = await payRent(d, mint, new PublicKey(o.feed), o.lamports, signatures); }
  const got = there && o.status === "ready" ? o : await startFeed(d, mint, o.status === "unfunded"); dropRent(d.store, new PublicKey(got.feed));
  rentsAhead(d.ctx); // while the price is on its way
  return { offer: got, read: await waitForPrice(d, new PublicKey(got.feed), env.pushFeed), paid };
}

export async function launchTokenFlow(d: TokenLaunchDeps, a: TokenLaunchArgs): Promise<TokenLaunchResult> {
  const checked: PlainOk = { finish: false };
  try { return await launch({ ...d, wallet: measured(d.wallet) }, a, checked); } catch (e) {
    if (e instanceof LockAsk) e.answer = checked; else if (tooLong(e)) throw new Error(WALLET_TOO_LONG, { cause: e });
    throw e;
  }
}
/** `checked`: filled with what a yes to `LockAsk` goes on by */
async function launch(d: TokenLaunchDeps, a: TokenLaunchArgs, checked: PlainOk): Promise<TokenLaunchResult> {
  const { ctx } = d, creator = d.wallet.publicKey, on = d.onStage ?? (() => {}), signatures: string[] = [];
  on("check");
  prewarmTxLanding(ctx.conn);
  if (!slotSecondsKnown()) void learnSlotSeconds(ctx.conn); // for the sentences that say how long a market without a price stays
  const changed = a.saidUnlocked ? await stillUnlocked(ctx) : null; // before the price feed is paid for; planOpen asks again
  if (changed) throw new PlanRefusal(changed);
  // the server's answer and the wallet's money are read beside the launcher's own settings; what each says is looked at in the same order as before
  const money = () => Promise.all([readWalletQuote(ctx, creator), balanceAt(ctx.conn, creator, "confirmed")]);
  const early = a.resume ? null : { quote: d.feed(a.mint, true), money: money() };
  early?.quote.catch(() => {}); early?.money.catch(() => {});
  let record = a.resume ?? null; const note = record && (await readAgain(d, () => notesOf(d, creator))).find((x) => x.record === record!.toBase58());
  const look = () => readTokenLaunch(ctx, creator, record!, note ? receiptOf(note) : undefined);
  let st: TokenLaunchState = record ? await readAgain(d, look) : { stage: "none" };
  // a market that is there keeps the config it was made with, and its loss buffer that config's times; one whose accounts are still empty gets the config of now
  // the lock takes the stake with the market, or after it (`late`) where it was made before it. What the page said can be old: the chain is asked again, and on any answer but yes the creator is asked
  const late = st.stage === "market" && !st.buffered, toLock = !a.plainOk && !!a.stakeLocked && (st.stage === "none" || st.stage === "made" || (late && !!st.lockReady)), /** a launch of an earlier version, whose market was made without its fund */ oldKind = !!note && !keysOf(note);
  // what the page said at this press or an earlier one of this launch, which its note keeps: a stake that is in without the lock is then said to be, whichever press opens the market
  const saidLocked = !!a.stakeLocked || !!note?.saidLocked; if (note && a.stakeLocked && !note.saidLocked) keepPending(d.store, bookOf(d), creator, { ...note, saidLocked: true });
  let plainStake: true | undefined = st.buffered && !st.locked && (st.lockReady || !!note?.saidLocked) ? true : undefined;
  // nothing is said of the lock that was not looked at: a page that has not read it did not say it at this press, though an earlier one of this launch did
  if (!a.stakeLocked && !a.plainOk && note?.saidLocked && (st.stage === "made" || (late && !!st.lockReady)) && (await readAgain(d, () => stakeLockThere(ctx)))) throw new LaunchPaused(LOCK_UNSEEN);
  const env = await readAgain(d, async () => tokenLaunchEnv(ctx, st.cfg, toLock && (await stakeLockThere(ctx))));
  const forget = () => dropPending(d.store, bookOf(d), creator, record!.toBase58());
  /** its market is over, as `st` was read. Where that answer had no market at all the note stays for now (unfinishedHere) */ const forgetOver = () => { if (!st.missing) forget(); };
  const filled = (how: "opening" | "found", notice?: EnableChain["notice"] | null) => endedFilled(how, notice) + (st.buffered ? stakeAfter(st.locked) : "");
  /** a launch whose market is over. Money in its vault, from another tab or an earlier press, is named with the way to it (#4255). The look has 2 seconds; where it fails, nothing is said of the vault */
  const overSays = async (): Promise<string> => {
    const now = await orUndefined(readEnableChain(ctx, st.market!, creator).catch(() => undefined), 2_000);
    if (now && now.lpEquity > 0n) return filled("found", now.notice);
    return st.buffered ? stakeIn(st, ENDED_BUFFERED) : endedLine(!!now);
  };
  const finish = (state: TradingState & Pick<EnableChain, "closed" | "notice">, how: "opening" | "found" = "opening"): TokenLaunchResult => { forget(); if (state.closed) throw new Error(filled(how, state.notice)); on("ready"); return { market: st.market!.toBase58(), record: record!.toBase58(), state, signatures: signatures.filter(Boolean), ...(plainStake ? { plainStake } : {}) }; };
  if (st.stage === "closed") { forgetOver(); throw new Error(await overSays()); }
  if (record && st.stage === "none") {
    if (note && (await settle(d, note)) === "gone") { forget(); throw new Error("Your last launch did not reach the network and no market was made. You can launch again."); }
    throw new LaunchPaused(UNKNOWN_FIRST);
  }
  // opened meanwhile in another tab or on another device: nothing left to pay for
  if (st.stage === "priced") { const now = await readAgain(d, () => readEnableChain(ctx, st.market!, creator)); if (now.stage === "ready") return finish(now, "found"); }
  // the stake that was withdrawn can have been put in again since, by an earlier Finish: under another receipt than the note's
  if ((st.taken || (st.stage === "priced" && !note)) && !(await readAgain(d, () => hasBuffer(ctx, creator, st.market!)))) { if (st.taken) forget(); throw new Error(TAKEN); }
  if (st.oldTerms) { forget(); throw new Error(st.buffered ? stakeIn(st, OLD_TERMS_BUFFERED) : OLD_TERMS); }
  let relay = note ? relayOf(note) : null, batch: SignedBatch | undefined;
  /** before a stake that the page had said is locked goes in, or is signed for, as a plain deposit */
  const askFirst = (): void => { if (saidLocked && !a.plainOk) throw new LockAsk(record?.toBase58() ?? null, st.stage === "market"); };
  if ((st.stage === "market" && !relay?.publicKey.equals(st.relay!)) || (st.stage === "made" && !(note && keysOf(note)))) throw new Error(st.buffered ? stakeIn(st, ELSEWHERE_BUFFERED) : ELSEWHERE);

  // the money check comes before the first approval: a market nobody can open is worse than none
  const first = st.stage === "none", problems = (usdc: bigint) => choiceProblems(a.choices, usdc, !!st.buffered, !first);
  // lib/tx.ts asks for its floor above the rent where it sends a step that makes an account by itself: every one for a wallet that signs one step at a time, and the opening of a market whose price is set already, whoever signs
  const floor = !canSignTogether(d.wallet) || st.stage === "priced" ? SOL_FLOOR_LAMPORTS : 0;
  const { needs } = launchSol(await rentPerByte(ctx.conn), st.stage, !!env.lock), tooLittle = (need: number, has: number) => new Error(`Launching takes about ${solUp(need)} for the new accounts${floor ? `, and ${solUp(floor)} more has to stay in the wallet` : ""}; this wallet holds ${(Math.floor(has / 1e6) / 1e3).toFixed(3)}.`);
  const [usdc, sol] = await lookTwice(d, once(early?.money, money), ([u, s]) => !problems(u).length && s >= needs + floor);
  const bad = problems(usdc);
  if (bad.length) throw new Error(bad.join(" "));
  if (!first && sol < needs + floor) throw tooLittle(needs, sol);

  const margins = { imBps: TOKEN_TERMS.imBps, mmBps: TOKEN_TERMS.mmBps, tradeFeeBps: TOKEN_TERMS.tradeFeeBps, maxMoveBps: TOKEN_TERMS.maxMoveBps };
  const chosen = { spreadBps: a.choices.spreadBps, ...(a.choices.maxLevX100 === undefined ? {} : { maxLevX100: a.choices.maxLevX100 }) };
  // the vault is filled only while the token has a price, and the market takes that price in the same transaction. One without the other moves nothing, as long as the market is active: on an ended one the price step does nothing (#4255). The same for a new launch and a finished one
  const openPlan = (market: PublicKey, rec: PublicKey, relayAt: PublicKey, feed: PublicKey) => planOpen(ctx, { creator, market, record: rec, dials: defaultDials(margins, creator, chosen), lpAmount: a.choices.lpAmount, saidUnlocked: a.saidUnlocked, before: [priceNow(env, relayAt, market, feed)] });
  let feedAt = st.feed;
  /** the checks of a launch that goes on, not those of a new one. A yes to `LockAsk` keeps those of the press that asked */
  const finishing = checked.finish = a.plainOk ? a.plainOk.finish : !first;
  if (late && !env.lock) askFirst(); // before the price feed is paid for again
  if (first || st.stage === "made") {
    await noneStopped(d, a, false, finishing); // also before a yes to a second market is asked for. A Finish that was given that yes is stopped by it all the same: another tab may have put the money in since
    const before = st, quote = await goingOn(before, true, async () => offer(await (early?.quote ?? d.feed(a.mint, true)))), need = needs + (quote.status === "unfunded" ? quote.lamports : 0);
    if (sol < need + floor) throw tooLittle(need, sol);
    // said before the rent is paid, and looked at again after the wait for the price: another tab or browser may have been at it meanwhile
    const mine = checked.seen = await noneStoppedThere(d, a, new PublicKey(quote.feed), false, finishing, a.plainOk?.seen);
    if (!env.lock) askFirst(); // the chain does not confirm the lock now: asked before anything is paid
    on("feed");
    const { offer: o, read, paid } = await goingOn(before, false, () => toStart(readyFeed(d, env, a.mint, quote, signatures))), cap = BigInt(o.oiCapUsd) * U;
    const free = await claimLaunch(d.store, creator, a.mint, d.now ?? Date.now, sleepOf(d));
    if (!free) throw new LaunchPaused(OTHER_TAB);
    let made: Made;
    try {
      const looks = async (): Promise<void> => { await noneStopped(d, a, paid, finishing); await noneStoppedThere(d, a, new PublicKey(o.feed), paid, finishing, mine); on("market"); };
      made = await createMarket(d, env, a, new PublicKey(o.feed), maxOiFor(cap < read.capUsd ? cap : read.capUsd, read.limPrice), openPlan, first ? null : relay, { looks })
        .catch((e: unknown) => { throw paid && e instanceof LaunchPaused && e.message === UNKNOWN_FIRST ? new LaunchPaused(UNKNOWN_FIRST + RENT_IN, { cause: e }) : e; });
    } finally { free(); }
    ({ record, relay, batch } = made); signatures.push(...made.signatures); feedAt = new PublicKey(o.feed);
    // signed together and confirmed: the next step is sent at once (it is refused, and sent again, while a node is behind). Anything else is read from the chain, and a node that is behind may not show it yet
    const receipt = launchKeys(relay).receipt.publicKey;
    if (batch && made.sure) st = { stage: "market", market: made.market, relay: relay.publicKey, buffered: true, ...(made.locked ? { locked: true } : {}) };
    else for (let i = 0; (st = await readAgain(d, () => readTokenLaunch(ctx, creator, record!, receipt))).stage === "none" || st.stage === "made" || /* its stake is in, by a later transaction than the market */ (made.sure && !st.buffered && st.stage !== "closed"); i++) { if (i > 20) throw new LaunchPaused(UNKNOWN_MARKET); await sleepOf(d)(500); }
    if (st.stage === "closed") { forgetOver(); throw new Error(await overSays()); }
    if (saidLocked && !st.locked) plainStake = true;
    if (!st.buffered) batch = undefined; // it was signed for a market that has its stake
  }

  const market = st.market!; feedAt = st.feed ?? feedAt;
  if (st.stage === "market") {
    let buffered = !!st.buffered; const label = () => (buffered ? "Setting its price…" : "Setting its price and insurance fund…");
    let step: Promise<{ signature: string }>, openAt = batch ? batch.plans.length - 1 : 1;
    if (batch) { on("price"); step = sendStep(d, batch, openAt - 1, label()).then((signature) => ({ signature })); }
    else {
      const o = await goingOn(st, true, async () => offer(await d.feed(a.mint, true))), { offer: got, read } = await goingOn(st, false, () => toStart(readyFeed(d, env, a.mint, o, signatures, true))), feed = feedAt = new PublicKey(got.feed);
      if (!capFits(st.maxOi!, read.limPrice, read.capUsd)) throw new Error(buffered ? stakeIn(st, ROSE_BUFFERED) : ROSE);
      if (late && env.lock) { on("market"); st = await stakeLate(d, { ...env, lock: env.lock }, a, st, { record: record!, relay: relay! }, signatures); buffered = !!st.buffered; }
      if (!buffered) askFirst(); // the price step would put it in as a plain deposit
      on("price");
      const sender: AddonFlowDeps["sender"] = canSignTogether(d.wallet) ? async (x) => signAndSendFirst(d, [await readAgain(d, () => openPlan(market, record!, relay!.publicKey, feed))], (b) => { batch = b; })(x) : d.sender;
      step = runPlan({ ...d, sender }, label(), () => readAgain(d, () => planPrice(ctx, env, { creator, relay: relay!, market, feed, ...(buffered ? {} : { stake: { amount: a.choices.bufAmount, receipt: launchKeys(relay!).receipt } }) })));
    }
    signatures.push(await step.then((x) => x.signature, async (e) => {
      // another tab may have done this very step: the chain says so
      const now = await readTokenLaunch(ctx, creator, record!, launchKeys(relay!).receipt.publicKey).catch(() => null);
      if (now?.stage === "priced") return "";
      if (!buffered && now?.buffered) { buffered = true; st = now; } // a stake that was on its way is in since: it is said where it is
      if (oldKind && !buffered && batch && !mayStillLand(e) && (await readBuffer(ctx, env, market).catch(() => null))) throw new LaunchPaused(BUFFER_MADE, { cause: e });
      return whyNoPrice(d, feedAt!, env.pushFeed, e, buffered, st);
    }));
    // it went in with the price, without the lock, unless one that was on its way was faster (planPrice)
    if (!buffered && saidLocked && !(await readTokenLaunch(ctx, creator, record!, launchKeys(relay!).receipt.publicKey).catch(() => null))?.locked) plainStake = true;
    st = { ...st, buffered: true }; // before the price or with it, the stake is in now
    if (batch) {
      // the market may have ended since the price step: the opening that was signed with it is not sent then (#4255)
      if (await endedNow(d, market)) { forget(); throw new Error(await overSays()); }
      on("open");
      try { signatures.push(await sendStep(d, batch, openAt, "Opening the market…")); } catch (e) {
        if ((await readEnableChain(ctx, market, creator).catch(() => null))?.stage !== "ready") return noPrice(e) ? whyNoPrice(d, feedAt!, env.pushFeed, e, true) : plainSetupRefusal("init-risk")(e);
      }
      return finish(await waitOpen(d, market));
    }
  }
  if (st.stage === "priced" && !(await livePrice(d, st.feed!, env.pushFeed))) { // left with its price set, perhaps yesterday
    on("feed");
    const o = await goingOn(st, true, async () => offer(await d.feed(a.mint, true)));
    await goingOn(st, false, async () => { await readyFeed(d, env, a.mint, o, signatures, true); await waitForPrice(d, st.feed!, env.pushFeed); });
  }
  on("open");
  const opened = await openTradingFlow(d, { market, record, creator, lpAmount: a.choices.lpAmount, saidUnlocked: a.saidUnlocked, ...chosen }, { before: [priceNow(env, st.relay!, market, feedAt!)] }).catch(async (e) => {
    // another tab opened it while this one was at it: the chain opens a market once, so nothing was paid here. Also where it is over by now: what that tab put in is in its vault.
    // Where this press knows already that it ended, the look has 2 seconds: a node that does not answer does not hold that back
    const held = e instanceof Error && e.message === MARKET_CLOSED_FILLED, ended = held || (e instanceof Error && (e.message === MARKET_ENDED_SIGNED || e.message === MARKET_CLOSED)), look = readEnableChain(ctx, market, creator).catch(() => null);
    const now = await (ended ? orUndefined(look, 2_000) : look);
    if (now?.stage === "ready") {
      // closed before this press sent anything: it did not open it
      if (now.closed && (held || (e instanceof Error && e.message === MARKET_CLOSED))) { forget(); throw new Error(filled("found", now.notice), { cause: e }); }
      return { signatures: [], state: now };
    }
    // it ended before the money went in: the stake is in its insurance fund since an earlier step, so "nothing was sent" is not the whole truth here (#4255)
    if (ended) { forget(); throw new Error(held ? filled("found", now ? now.notice : null) : stakeIn(st, ENDED_BUFFERED), { cause: e }); }
    // the price that goes in with the money stopped in the last moment
    return noPrice(e) ? whyNoPrice(d, feedAt!, env.pushFeed, e, true) : Promise.reject(e);
  });
  signatures.push(...opened.signatures);
  return finish(opened.state);
}
