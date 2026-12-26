/**
 * One press: a market on a token, open for trading.
 *   feed     a token without a running price feed gets one: the creator pays its rent (one approval), the server starts it, two of three pushers agree on a price (about half a minute)
 *   market, price, open   signed together in one approval with a wallet that can do that, one by one otherwise
 * The wait comes before anything else is paid: a page closed in it loses nothing, and the next press finds the feed running. A press on a launch that stopped later reads the
 * chain and goes on from there (state.ts); money already in is never sent again, because each transaction can land only once.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import type { EnginePlan } from "../../types";
import type { FeedOffer, FeedRead, FeedReply } from "@/lib/feeds/client";
import { BusyError, feedIsLive, feedProblem, readFeedAccount } from "@/lib/feeds/client";
import { EngineRefusal, lookTwice, readAgain, runPlan, type AddonFlowDeps } from "../context";
import { canSignTogether, sendStep, signAndSendFirst, type OpenDeps, type SignedBatch } from "../launcher/open";
import { mayStillLand } from "../launcher/flows";
import { invalidateDeduped } from "../../poll";
import { slotsToText } from "../../slot-time";
import { defaultDials, openTradingFlow, planOpen, plainSetupRefusal, readEnableChain, readWalletQuote, waitOpen, type TradingState } from "../views/enable";
import { BufferSpoilt, planFeedRent, planMarket, planPrice, readBuffer, rentsAhead, tokenLaunchEnv, type TokenLaunchEnv } from "./plans";
import type { Transaction } from "@solana/web3.js";
import { atomicSendMayHaveBroadcast, isNotBroadcast, prewarmTxLanding } from "@/lib/tx";
import { isRefusedAfterSigning } from "@/lib/error-text";
import { capFits, choiceProblems, maxOiFor, TOKEN_TERMS, U, type TokenChoices } from "./terms";
import { askingRent, dropPending, dropRent, keepAsking, keepPending, keepRent, rentUntil, pendingLaunches, readTokenLaunch, relayOf, relaySeedOf, TOKEN_LAUNCH_SOL, type PendingLaunch, type PendingStore, type TokenLaunchState } from "./state";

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
export interface TokenLaunchArgs { mint: string; symbol: string; choices: TokenChoices; /** finish this one instead of making a new market */ resume?: PublicKey }
export interface TokenLaunchResult { market: string; record: string; state: TradingState; signatures: string[] }

/** how long the page waits for the server, and for a first price, before it stops with a launch that can be finished later */
export const FEED_START_MS = 90_000, FIRST_PRICE_MS = 180_000, FEED_LOOK_MS = 750;
export class LaunchPaused extends Error { override name = "LaunchPaused"; }
/** this token cannot have a market (any more): the reasons are sentences for the user */
export class TokenRefused extends Error { override name = "TokenRefused"; constructor(readonly reasons: string[]) { super(reasons.join(" ")); } }

export const UNKNOWN_FIRST = "It is not known yet whether your last launch reached the network, so nothing new was sent. Wait a minute, then press again.";
export const endedLine = (): string => `This market ended before it opened: without a price anybody may close it after about ${slotsToText(TOKEN_TERMS.maxStaleness)}. None of your USDC went in. You can launch a new one.`;
/** started before the terms of a new market changed (its funding would never fade): finished, it would be in no list and take no order */
export const OLD_TERMS = "This launch was started with older terms, and a market with them is not shown any more. Nothing more was sent, and none of your USDC went in. You can launch a new one.";
export const OLD_TERMS_BUFFERED = "This launch was started with older terms, and a market with them is not shown any more. Nothing more was sent. Your loss buffer is still in it: ask for it back in your portfolio. You can launch a new one.";
export const ENDED_BUFFERED = "This market ended before it opened. Your loss buffer is still in it: ask for it back in your portfolio. You can launch a new one.";
export const ROSE = "The token's price has risen so much that this market's size limit no longer fits, so it cannot be opened now. None of your USDC went in. Launch a new one: the price feed is already paid for.";
export const PRICE_LATE = "The price servers have not agreed on a price for this token yet, so no market was made. The price feed is paid for: press Launch again in a few minutes.";
export const PRICE_GONE = "The token's price is not fresh right now. Your market is there and nothing more was sent. Press Finish launch in a minute.";
export const BUFFER_MADE = "Somebody else made this market's loss buffer account a moment before you. Nothing is lost and none of your USDC went in: press Finish launch.";
export const BUFFER_SPOILT = "Somebody else put money into this market's loss buffer first, in a way that would keep it from ever earning fees. So nothing of yours was sent: only the rent of the market's accounts is spent. Launch again; the price feed is already paid for.";
export const ELSEWHERE = "This launch was started in another browser and stopped before the market had a price. Finish it there, or launch again here: only the rent of its accounts is spent, none of your USDC.";
const STOPPED = "Stopped. The price feed is paid for: press Launch to go on.";
/** the refusals a creator can meet in the price step, in plain words */
const PLAIN: Record<number, string> = {
  983: ROSE, 300: PRICE_GONE, 965: PRICE_GONE, 301: "The price servers disagree by too much right now. Nothing more was sent. Press Finish launch again in a minute.",
  108: "Not enough USDC or SOL in this wallet. Nothing more was sent. Add some, then press again.",
};

const sleepOf = (d: TokenLaunchDeps) => d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
const offer = (r: FeedReply): FeedOffer => { if (r.status === "refused") throw new TokenRefused(r.reasons); return r; };
const BLOCKS = 150, LOOK_ALIVE_MS = 20_000;
/** launches in flight are written down under the deployment's first launcher config, whichever one the market is made under */
const bookOf = (d: Pick<TokenLaunchDeps, "ctx">): PublicKey => d.ctx.dep.launcher!.cfg;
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
  const until = (await lastBlock(d.ctx.conn)) + BLOCKS; keepPending(d.store, d.ctx.dep.launcher!.cfg, creator, { ...p, until }); return until;
}
/** the creator does not want to wait for a launch whose fate is not known: it is forgotten here. Should it land after all, its market ends by itself, and only its rent is spent */
export const forgetLaunch = (d: Pick<TokenLaunchDeps, "ctx" | "store"> & { creator: PublicKey }, record: string): void => dropPending(d.store, d.ctx.dep.launcher!.cfg, d.creator, record);

/** did a first transaction whose fate is unknown land? "gone" only when the chain is past the last block that could include it and the record is still not there */
async function settle(d: TokenLaunchDeps, p: PendingLaunch): Promise<"landed" | "gone" | "unknown"> {
  const height = await d.ctx.conn.getBlockHeight("finalized");
  if ((await readTokenLaunch(d.ctx, d.wallet.publicKey, new PublicKey(p.record))).stage !== "none") return "landed";
  return height > (await endOf(d, d.wallet.publicKey, p)) ? "gone" : "unknown";
}

/** launches of this wallet that this browser started and that are not open, newest first; the ones that never reached the chain are forgotten */
export async function unfinishedHere(d: Pick<TokenLaunchDeps, "ctx" | "store"> & { creator: PublicKey }): Promise<{ launch: PendingLaunch; state: TokenLaunchState; unsure: boolean }[]> {
  const cfg = d.ctx.dep.launcher!.cfg, out: { launch: PendingLaunch; state: TokenLaunchState; unsure: boolean }[] = [];
  for (const launch of pendingLaunches(d.store, cfg, d.creator)) {
    const height = await d.ctx.conn.getBlockHeight("finalized"), state = await readTokenLaunch(d.ctx, d.creator, new PublicKey(launch.record));
    const open = state.stage === "priced" && (await readEnableChain(d.ctx, state.market!, d.creator)).stage !== "no-risk";
    if (open || state.stage === "closed" || (state.stage === "none" && height > (await endOf(d, d.creator, launch)))) dropPending(d.store, cfg, d.creator, launch.record);
    else out.push({ launch, state, unsure: state.stage === "none" });
  }
  return out;
}

interface Made { record: PublicKey; market: PublicKey; relay: Keypair; signature: string; /** the steps after it, signed in the same approval */ batch?: SignedBatch }
async function createMarket(d: TokenLaunchDeps, env: TokenLaunchEnv, a: TokenLaunchArgs, feed: PublicKey, maxOi: bigint, openPlan: (market: PublicKey, record: PublicKey) => Promise<EnginePlan>): Promise<Made> {
  const { conn } = d.ctx, creator = d.wallet.publicKey, record = Keypair.generate(), market = Keypair.generate(), relay = Keypair.generate();
  const note: PendingLaunch = { record: record.publicKey.toBase58(), market: market.publicKey.toBase58(), mint: a.mint, symbol: a.symbol, relay: relaySeedOf(relay), at: (d.now ?? Date.now)(), until: null,
    chose: { spreadBps: `${a.choices.spreadBps}`, lpAmount: `${a.choices.lpAmount}`, bufAmount: `${a.choices.bufAmount}`, ...(a.choices.maxLevX100 === undefined ? {} : { maxLevX100: `${a.choices.maxLevX100}` }), ...(a.choices.feesTo === undefined ? {} : { feesTo: a.choices.feesTo }) } };
  const together = canSignTogether(d.wallet);
  const [plan, rest] = await Promise.all([
    readAgain(d, () => planMarket(d.ctx, env, { creator, record, market, relay: relay.publicKey, maxOi })),
    together ? readAgain(d, () => Promise.all([planPrice(d.ctx, env, { creator, relay, market: market.publicKey, feed, bufAmount: a.choices.bufAmount }), openPlan(market.publicKey, record.publicKey)])) : [],
  ]);
  let batch: SignedBatch | undefined;
  const sender: AddonFlowDeps["sender"] = together ? signAndSendFirst(d, rest, (b) => { batch = b; }) : d.sender;
  // written down BEFORE the wallet opens: a page closed while the transaction is on its way must not make a second market
  keepPending(d.store, bookOf(d), creator, note);
  try {
    const { signature } = await whileOpen(conn, (until) => keepPending(d.store, bookOf(d), creator, { ...note, until }), () => runPlan({ ...d, sender }, "Creating the market…", async () => plan));
    return { record: record.publicKey, market: market.publicKey, relay, signature, batch };
  } catch (e) {
    if (mayStillLand(e)) {
      // any block hash it was signed with ends no later than one read now
      const until = await conn.getLatestBlockhash("confirmed").then((b) => b.lastValidBlockHeight, () => null);
      keepPending(d.store, bookOf(d), creator, { ...note, until });
      if ((await settle(d, { ...note, until }).catch(() => "unknown")) === "landed") return { record: record.publicKey, market: market.publicKey, relay, signature: "", batch };
      throw new LaunchPaused(UNKNOWN_FIRST, { cause: e });
    }
    // "the network did not take it" is a node's word after the wallet has signed: the note, and the only key to the market in it, stays until the chain is past the last block that could take it in
    if (isRefusedAfterSigning(e)) { keepPending(d.store, bookOf(d), creator, { ...note, until: await lastBlock(conn).catch(() => null) }); throw e; }
    dropPending(d.store, bookOf(d), creator, note.record);
    throw e;
  }
}

/** the feed is there and pushed: asks the registrar until it says so. The rent it waits for can take a moment to show on the server's node */
async function startFeed(d: TokenLaunchDeps, mint: string): Promise<FeedOffer> {
  const end = (d.now ?? Date.now)() + FEED_START_MS, sleep = sleepOf(d);
  for (let wait = 1_500; ; wait = Math.min(wait * 2, 10_000)) {
    let why: unknown;
    try { const o = offer(await d.feed(mint, false)); if (o.status !== "unfunded") return o; why = new Error("The price feed's rent has not arrived yet."); } catch (e) {
      if (!(e instanceof BusyError)) throw e instanceof TokenRefused ? e : new LaunchPaused(`${e instanceof Error ? e.message : String(e)}`, { cause: e });
      why = e;
    }
    if (d.stopped?.()) throw new LaunchPaused(STOPPED);
    if ((d.now ?? Date.now)() + wait > end) throw new LaunchPaused(`${(why as Error).message} Press again in a few minutes: what is paid already counts.`, { cause: why });
    await sleep(wait);
  }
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
const plain = (e: unknown): never => { if (e instanceof BufferSpoilt) throw new Error(BUFFER_SPOILT, { cause: e }); throw e instanceof EngineRefusal && e.code !== null && PLAIN[e.code] ? new LaunchPaused(PLAIN[e.code], { cause: e }) : e; };

const ASK_AGAIN_MS = 2_000, ASK_OLD_MS = 6_000, LOOK_MS = 1_000;
export const ASKED_ELSEWHERE = "Your wallet asks for this in another window of this browser. Answer it there.";
/**
 * The rent of the price feed, paid once. Two notes say where it stands, for another tab and after a reload: while the wallet asks, a word that has to be repeated and is old after some
 * seconds without that (a page that was reloaded in front of an open wallet window left nothing on its way); from the signature on, the block after which it can no longer land.
 * A payment that may still land is not sent again: the server looks at the feed's address until the rent is there.
 */
async function payRent(d: TokenLaunchDeps, feed: PublicKey, lamports: number, signatures: string[]): Promise<void> {
  const now = d.now ?? Date.now, { conn } = d.ctx;
  let height = 0;
  for (;;) {
    height = await conn.getBlockHeight("finalized"); const asked = askingRent(d.store, feed), until = rentUntil(d.store, feed);
    if (until !== null && height <= until) return;
    if (asked === null || now() - asked > ASK_OLD_MS) { keepAsking(d.store, feed, now()); break; } // at once: another tab may be here at this very moment
    if (d.stopped?.()) throw new LaunchPaused(STOPPED);
    d.onStatus?.(ASKED_ELSEWHERE);
    await sleepOf(d)(LOOK_MS);
  }
  let over = false, signedOnce = false;
  const beat = setInterval(() => { if (!signedOnce && !over) keepAsking(d.store, feed, now()); }, ASK_AGAIN_MS); (beat as { unref?: () => void }).unref?.();
  /** what is signed now can land until its block hash ends; kept first for as long as can be, then exactly */
  const signed = async () => { signedOnce = true; keepRent(d.store, feed, height + 3 * BLOCKS); const b = await lastBlock(conn).catch(() => null); if (!over && b !== null) keepRent(d.store, feed, b + BLOCKS); };
  const w = d.wallet, marks = <T,>(f: ((tx: Transaction) => Promise<T>) | undefined, sends: boolean) => f && (async (tx: Transaction) => {
    try { const r = await f.call(w, tx); void signed(); return r; } catch (e) { if (sends && !isNotBroadcast(e) && atomicSendMayHaveBroadcast(e)) void signed(); throw e; }
  });
  const wallet = { ...w, publicKey: w.publicKey, ...(w.signTransaction ? { signTransaction: marks(w.signTransaction, false) } : {}), ...(w.signAndSendTransaction ? { signAndSendTransaction: marks(w.signAndSendTransaction, true) } : {}) } as typeof w;
  try { signatures.push((await runPlan({ ...d, wallet }, "Paying for the price feed…", async () => planFeedRent(w.publicKey, feed, lamports))).signature); }
  catch (e) { if (!mayStillLand(e)) { over = true; dropRent(d.store, feed); throw e; } await signed(); }
  finally { over = true; clearInterval(beat); }
}

/** a running feed for this token, with a price a market can start on. Pays the rent when `o` says it is missing */
async function readyFeed(d: TokenLaunchDeps, env: TokenLaunchEnv, mint: string, o: FeedOffer, signatures: string[]): Promise<{ offer: FeedOffer; read: FeedRead }> {
  if (o.status === "unfunded" && o.lamports > 0) await payRent(d, new PublicKey(o.feed), o.lamports, signatures);
  const got = await startFeed(d, mint); dropRent(d.store, new PublicKey(got.feed));
  rentsAhead(d.ctx); // while the price is on its way
  return { offer: got, read: await waitForPrice(d, new PublicKey(got.feed), env.pushFeed) };
}

export async function launchTokenFlow(d: TokenLaunchDeps, a: TokenLaunchArgs): Promise<TokenLaunchResult> {
  const { ctx } = d, creator = d.wallet.publicKey, on = d.onStage ?? (() => {}), signatures: string[] = [];
  on("check");
  prewarmTxLanding(ctx.conn);
  // the server's answer and the wallet's money are read beside the launcher's own settings; what each says is looked at in the same order as before
  const money = () => Promise.all([readWalletQuote(ctx, creator), ctx.conn.getBalance(creator, "confirmed")]);
  const early = a.resume ? null : { quote: d.feed(a.mint, true), money: money() };
  early?.quote.catch(() => {}); early?.money.catch(() => {});
  const env = await readAgain(d, () => tokenLaunchEnv(ctx, a.resume ? undefined : a.choices.feesTo)); // a market that is there keeps the split it was made with
  let record = a.resume ?? null, st: TokenLaunchState = record ? await readAgain(d, () => readTokenLaunch(ctx, creator, record!)) : { stage: "none" };
  const forget = () => dropPending(d.store, bookOf(d), creator, record!.toBase58());
  const finish = (state: TradingState): TokenLaunchResult => { forget(); on("ready"); return { market: st.market!.toBase58(), record: record!.toBase58(), state, signatures: signatures.filter(Boolean) }; };
  if (st.stage === "closed") { forget(); throw new Error(st.buffered ? ENDED_BUFFERED : endedLine()); }
  const note = record && pendingLaunches(d.store, bookOf(d), creator).find((x) => x.record === record!.toBase58());
  if (record && st.stage === "none") {
    if (note && (await settle(d, note)) === "gone") { forget(); throw new Error("Your last launch did not reach the network and no market was made. You can launch again."); }
    throw new LaunchPaused(UNKNOWN_FIRST);
  }
  // opened meanwhile in another tab or on another device: nothing left to pay for
  if (st.stage === "priced") { const now = await readAgain(d, () => readEnableChain(ctx, st.market!, creator)); if (now.stage === "ready") return finish(now); }
  if (st.oldTerms) { forget(); throw new Error(st.buffered ? OLD_TERMS_BUFFERED : OLD_TERMS); }
  let relay = note ? relayOf(note) : null, batch: SignedBatch | undefined;
  if (st.stage === "market" && !relay?.publicKey.equals(st.relay!)) throw new Error(ELSEWHERE);

  // the money check comes before the first approval: a market nobody can open is worse than none
  const problems = (usdc: bigint) => choiceProblems(a.choices, usdc, st.stage === "priced"), first = st.stage === "none";
  const [usdc, sol] = await lookTwice(d, once(early?.money, money), ([u, s]) => !problems(u).length && !(first && s < TOKEN_LAUNCH_SOL));
  const bad = problems(usdc);
  if (bad.length) throw new Error(bad.join(" "));

  const margins = { imBps: TOKEN_TERMS.imBps, mmBps: TOKEN_TERMS.mmBps, tradeFeeBps: TOKEN_TERMS.tradeFeeBps, maxMoveBps: TOKEN_TERMS.maxMoveBps };
  const chosen = { spreadBps: a.choices.spreadBps, ...(a.choices.maxLevX100 === undefined ? {} : { maxLevX100: a.choices.maxLevX100 }) };
  const openPlan = (market: PublicKey, rec: PublicKey) => planOpen(ctx, { creator, market, record: rec, dials: defaultDials(margins, creator, chosen), lpAmount: a.choices.lpAmount });
  if (st.stage === "none") {
    for (const p of pendingLaunches(d.store, bookOf(d), creator)) if ((await settle(d, p)) === "unknown") throw new LaunchPaused(UNKNOWN_FIRST);
    const quote = offer(await (early?.quote ?? d.feed(a.mint, true))), need = TOKEN_LAUNCH_SOL + (quote.status === "unfunded" ? quote.lamports : 0);
    if (sol < need) throw new Error(`Launching takes about ${(need / 1e9).toFixed(3)} SOL for the new accounts; this wallet holds ${(sol / 1e9).toFixed(3)}.`);
    on("feed");
    const { offer: o, read } = await readyFeed(d, env, a.mint, quote, signatures), cap = BigInt(o.oiCapUsd) * U;
    on("market");
    const made = await createMarket(d, env, a, new PublicKey(o.feed), maxOiFor(cap < read.capUsd ? cap : read.capUsd, read.limPrice), openPlan);
    ({ record, relay, batch } = made); signatures.push(made.signature);
    // signed together and confirmed: the next step is sent at once (it is refused, and sent again, while a node is behind). Anything else is read from the chain, and a node that is behind may not show it yet
    if (batch && made.signature) st = { stage: "market", market: made.market, relay: relay.publicKey };
    else for (let i = 0; (st = await readAgain(d, () => readTokenLaunch(ctx, creator, record!))).stage === "none"; i++) { if (i > 20) throw new LaunchPaused(UNKNOWN_FIRST); await sleepOf(d)(500); }
  }

  const market = st.market!;
  if (st.stage === "market") {
    let step: Promise<{ signature: string }>, openAt = 2;
    if (batch) { on("price"); step = sendStep(d, batch, 1, "Setting its price and loss buffer…").then((signature) => ({ signature })); }
    else {
      const o = offer(await d.feed(a.mint, true)), { offer: got, read } = await readyFeed(d, env, a.mint, o, signatures), feed = new PublicKey(got.feed);
      if (!capFits(st.maxOi!, read.limPrice, read.capUsd)) throw new Error(ROSE);
      on("price"); openAt = 1;
      const sender: AddonFlowDeps["sender"] = canSignTogether(d.wallet) ? async (x) => signAndSendFirst(d, [await readAgain(d, () => openPlan(market, record!))], (b) => { batch = b; })(x) : d.sender;
      step = runPlan({ ...d, sender }, "Setting its price and loss buffer…", () => readAgain(d, () => planPrice(ctx, env, { creator, relay: relay!, market, feed, bufAmount: a.choices.bufAmount })));
    }
    signatures.push(await step.then((x) => x.signature, async (e) => {
      // another tab may have done this very step: the chain says so
      if ((await readTokenLaunch(ctx, creator, record!).catch(() => null))?.stage === "priced") return "";
      if (batch && !mayStillLand(e) && (await readBuffer(ctx, env, market).catch(() => null))) throw new LaunchPaused(BUFFER_MADE, { cause: e });
      return plain(e);
    }));
    if (batch) {
      on("open");
      try { signatures.push(await sendStep(d, batch, openAt, "Opening the market…")); } catch (e) {
        if ((await readEnableChain(ctx, market, creator).catch(() => null))?.stage !== "ready") return plainSetupRefusal("init-risk")(e);
      }
      return finish(await waitOpen(d, market));
    }
  }
  on("open");
  const opened = await openTradingFlow(d, { market, record, creator, lpAmount: a.choices.lpAmount, ...chosen }, { priced: true }).catch(async (e) => {
    // another tab opened it while this one was at it: the chain opens a market once, so nothing was paid here
    const now = await readEnableChain(ctx, market, creator).catch(() => null);
    if (now?.stage === "ready") return { signatures: [], state: now };
    throw e;
  });
  signatures.push(...opened.signatures);
  return finish(opened.state);
}
