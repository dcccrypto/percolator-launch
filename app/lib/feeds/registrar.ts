/**
 * Feed registrar (POST /api/lean/feeds): one PushFeed feed per mint, signed by the server's feed-admin key, devnet only. Idempotent: the log is asked for
 * the mint first, and the feed key is derived from the admin key and the mint, so two requests (or two instances) can only ever make the same account.
 * The key is never logged or returned.
 *
 * WHO PAYS. The rent of a new feed comes from whoever wants it: the first answer ("unfunded") names the feed's address and the lamports, the caller's wallet sends them there
 * (the app does it in the transaction that creates the market) and asks again. The server looks at the address, never at a claim. So the admin key spends a ticket and a fee
 * per start and nothing more, and never signs a transaction somebody else built. A quote also says when nothing can be started now: nobody pays first and hears it after. Lamports sent to a feed that is then refused stay there and pay for the next try.
 * A caller names a mint and nothing else: the pools, the unit, the cap and the policy come from the server's own reads.
 */
import { createHmac, createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, type Connection, type Signer, type Transaction } from "@solana/web3.js";
import { collectFacts, daySwing, feedSymbol, UpstreamError, type Fetch } from "./collect";
import { markOf, type Mark } from "./owners";
import { byName } from "./by-name";
import { apart, canBeEmptied, capFor, emptiedBy, judge, LEAST_MARKET_CAP_USD, ownPrice, proposedSpreadBps, RULES, seenBy, SERVERS_SIDE_USD, TOO_LITTLE, unlooked, usd, type Look, type PoolFact, type RuleConfig, type Stays, type TokenFacts, type Verdict } from "./rules";
import { displaySymbol, type Flag, type FeedEvent, type Tier } from "./user-policy";
import { rentFor } from "@/lib/engine/rent";
import { createFeedTx, deriveCallerMark, deriveHourMark, deriveTicket, deriveWakeMark, FEED_SIZE, isAllocated, parseFeed, TICKET_SIZE, wakeFeedTx, warmFeedTx, type FeedRecord, type Ticket } from "./pushfeed";
import { feedAccounts, feedLogComplete, readFeedLog, rememberFeed, seenFeeds, unreadFeeds, type Ids, type LogFeed } from "./feed-log";
import { accountsOfFeed, TOKEN_ACCOUNTS, type Places } from "./places";

export const ADMIN_ENV = "LEAN_FEED_ADMIN_KEYPAIR";
export const ADMIN_FILE_ENV = "LEAN_FEED_ADMIN_KEYPAIR_FILE";
export const PROGRAM_ENV = "LEAN_PUSHFEED_PROGRAM";
export const SET_ENV = "LEAN_PUSHFEED_SET";
/** a feed with no quorum for this long is not being pushed */
export const STALE_SLOTS = 150n;
export const WAKE_EVERY_MS = 5 * 60_000;
export const WARM_ENV = "LEAN_FEED_WARM";
/** the pushers read a warmed token's pools for this long; and the notes an hour this instance sends, in all and for one visitor. Each costs the admin key one fee */
export const WARM_EVERY_MS = 90_000;
export const WARM_PER_HOUR = 30;
export const WARM_PER_IP = 10;
/** pushers that all stop leave every feed as it was: for this many slots (about an hour) a feed still holds its place if it was pushed along with the newest one */
export const STALL_SLOTS = 9_000n;
/** another server took the ticket first: try this many times */
const TICKET_TRIES = 5;
/** this many rejected transactions in a row: nothing is sent for PAUSE_MS, then one is tried at a time until one succeeds */
export const MAX_REJECTIONS = 3;
export const PAUSE_MS = 10 * 60_000;
/**
 * A refusal in preflight costs no fee, and a node that is behind gives one for a transaction that is good. It takes this many different feeds in a row (one creator
 * pressing again is one), and the pause is short.
 */
export const REFUSED_PAUSE_MS = 30_000;
/** nothing left the server for a feed: its count is given back, so this is what holds somebody who presses again and again */
export const FEED_REST_MS = 5_000;
const HOUR = 3_600_000;
/** with the rent paid, the depth a new feed needs is this part of what a quote needs */
export const PAID_SLACK = 0.9;
/** the feed's address is the same at every try (deriveFeedKey), so what is there counts the next time */
const paidLine = (lamports: number): string => `The price feed's rent (${(lamports / 1e9).toFixed(4)} SOL) is paid and stays at its address: it is used when the token passes and you press again.`;
const NOT_WORKING = "Starting price feeds is not working right now. Try again in 10 minutes.";
const BUSY = "Many price feeds are being started right now. Try again in half a minute.";
const MANY = "Many price feeds are being created right now, and this hour's are used up.";
const ONE_EACH = "Many price feeds are being created right now, so each visitor can start one this hour.";
const ONE_WAKE = "You have started a sleeping price feed again this hour, and each visitor can do that once an hour. A token that never had a price feed is not held up by this.";
/** with less room than two hours of starts nothing is started this long after an hour begins (see ticketFor) */
export const TURN_MS = 30_000;
const LOADING = "The list of price feeds is still loading. Try again in a few seconds.";
/** what a quote says while the owners of a pool are read (owners.ts). The page asks again by itself, and the check goes on meanwhile */
export const CHECKING = "Still checking who owns this token's pools. Try again in a few seconds.";
export const OWNERS_UNREAD = "Who owns this token's pools could not be checked right now. Try again in a minute.";
/** one request waits so long for it: less than the page waits for its answer */
export const OWNERS_WAIT_MS = 12_000;
/** a feed that exists keeps its pools for good, and the money in them comes and goes: no new market on it only under these lines, so that it does not flip between yes and no */
export const KEPT_STAYS = { stayOne: 1 / 3, stayThree: 0.1 };
const JUST_CREATED = "This token's price feed was just created. Try again in a few seconds.";

export function readIds(env: NodeJS.ProcessEnv = process.env): Ids | null {
  try {
    const program = env[PROGRAM_ENV]?.trim(), set = env[SET_ENV]?.trim();
    return program && set ? { program: new PublicKey(program), set: new PublicKey(set) } : null;
  } catch { return null; }
}
export function readAdmin(env: NodeJS.ProcessEnv = process.env, read: (p: string) => string = (p) => readFileSync(p, "utf8")): Keypair | null {
  try {
    const file = env[ADMIN_FILE_ENV]?.trim(), raw = file ? read(file) : env[ADMIN_ENV]?.trim();
    if (!raw) return null;
    const bytes = Uint8Array.from(JSON.parse(raw) as number[]);
    if (bytes.length !== 64) throw new Error("length");
    return Keypair.fromSecretKey(bytes);
  } catch {
    console.error("[lean-feeds] the feed admin key could not be read; feed creation is off");
    return null;
  }
}

export function deriveFeedKey(admin: Keypair, set: PublicKey, mint: string): Keypair {
  const secret = createHash("sha256").update("user-feed-secret:v1").update(admin.secretKey.subarray(0, 32)).digest();
  return Keypair.fromSeed(createHmac("sha256", secret).update(`user-feed:v1:${set.toBase58()}:${mint}`).digest());
}

export interface FeedView { feed: string; mint: string; symbol: string; displaySymbol: string; unitExp: number; tier: Tier; flags: Flag[] }
export const view = (e: FeedEvent): FeedView => ({ feed: e.f, mint: e.m, symbol: e.s, displaySymbol: displaySymbol(e.s, e.u), unitExp: e.u, tier: e.t, flags: e.g });

/** what the app proposes for a market on this feed: the cap (whole dollars), the spread (bps) and the token's price now (null = could not be read) */
export interface Terms { oiCapUsd: number; /** the test floor decided the cap, not the pools */ testOnly?: true; spreadBps: number; priceUsd: number | null }
export type RegisterResult =
  | ({ status: "created" | "ready" | "woken"; signature?: string } & Terms & FeedView)
  /** a quote: nothing was sent. `lamports` = still to be sent to `feed` before it can be made */
  | ({ status: "unfunded"; lamports: number } & Terms & FeedView)
  /** a quote: the feed exists and nobody pushes it now; the next call that is no quote starts it */
  | ({ status: "asleep" } & Terms & FeedView)
  | { status: "refused"; reasons: string[] }
  | { status: "limited"; error: string; retryAfterSec: number }
  /** the price servers have no place for one more token */
  | { status: "full"; error: string }
  | { status: "unavailable"; error: string };
const unavailable = (error: string): RegisterResult => ({ status: "unavailable", error });
/** said before anybody pays. Whoever has paid already is told by the page that the rent stays */
export const NO_ROOM = "No room for new tokens now: the price servers follow only so many at once, and every place is taken. A token without a market gives its place back about an hour after it was started; while all of them have markets, none comes free.";
const full: RegisterResult = { status: "full", error: NO_ROOM };
export const NOT_HERE = "not available on this deployment";

export interface Deps {
  conn: Connection; admin: Keypair; ids: Ids; send: (conn: Connection, tx: Transaction, signers: Signer[]) => Promise<string>;
  fetch?: Fetch; cfg?: RuleConfig; now?: () => number;
  /** told what a new feed would be made of when somebody only asks (a quote). Off unless the deployment sets WARM_ENV */
  warm?: (event: FeedEvent) => void;
  /** what the price servers say about their places; null = nothing, count here */
  places?: () => Promise<Places | null>;
  /** who can empty a pool (owners.ts). Without it nobody looks */
  owners?: { check: (pool: string, /** the pool as it is now */ mark?: Mark) => Promise<Look> };
}

/** starts (creations and wakes) charged to an IP. Per server instance: the limits that hold for all of them together are the tickets and the capacity */
const made: { at: number; ip: string; wake: boolean }[] = [];
/** feeds this instance started; `failed` = the outcome is unknown, so it holds a place but may be tried again */
const mine = new Map<string, { at: number; failed?: boolean }>();
/** tickets this instance used or is using, as "hour:n": the chain may not show them yet */
const held = new Set<string>();
const inflight = new Map<string, Promise<RegisterResult>>(), waiting = new Map<string, Promise<RegisterResult>>();
let pending = 0, rejections = 0, pausedUntil = 0, refusedUntil = 0;
/** feeds whose transaction was refused before it was sent, since the last one that was sent */
const refused = new Set<string>();
/** until when a feed (or, for a warm note, a mint) is left alone after a send that never left */
const resting = new Map<string, number>();
const rests = (key: string, now: number): boolean => (resting.get(key) ?? 0) > now;
function rest(key: string, until: number, now: number): void { for (const [k, t] of resting) if (t <= now) resting.delete(k); resting.set(key, until); }
export function resetRegistrar(): void { seenNow = null; refusals.clear(); resting.clear(); made.length = 0; warmed.length = 0; mine.clear(); held.clear(); inflight.clear(); waiting.clear(); refused.clear(); pending = 0; rejections = 0; pausedUntil = 0; refusedUntil = 0; }
/** what this caller was charged in `list`. "unknown" (no address could be read) is not one caller: everybody would share its limit */
const ofCaller = <T extends { ip: string }>(list: T[], ip: string): T[] => (ip === "unknown" ? [] : list.filter((x) => x.ip === ip));
const hourOf = (at: number): number => Math.floor(at / HOUR);
/** who asked, as it stands on the chain: salted with the admin key, so nobody can try a list of addresses against it */
const callerOf = (admin: Keypair, ip: string): string | null => (ip === "unknown" ? null : createHmac("sha256", admin.secretKey.subarray(0, 32)).update(`feed-caller:v1:${ip}`).digest("base64url").slice(0, 11));

const warmed: { at: number; ip: string; mint: string }[] = [];
/** tell the pushers about a token somebody is looking at. false = nothing was sent. A failure costs speed only, so it is never reported to the visitor */
export async function warmFeed(d: Deps, event: FeedEvent, ip: string): Promise<boolean> {
  const now = (d.now ?? Date.now)(), cfg = d.cfg ?? RULES.devnet;
  while (warmed.length && now - warmed[0]!.at >= HOUR) warmed.shift();
  if (warmed.length >= WARM_PER_HOUR || ofCaller(warmed, ip).length >= WARM_PER_IP || warmed.some((w) => w.mint === event.m && now - w.at < WARM_EVERY_MS) || rests(`warm:${event.m}`, now)) return false;
  const note = { at: now, ip, mint: event.m };
  warmed.push(note); // in the same synchronous step as the check
  /** nothing was sent: nothing is charged, but this mint waits its turn */
  const uncharge = () => { if (warmed.includes(note)) { warmed.splice(warmed.indexOf(note), 1); rest(`warm:${event.m}`, now + WARM_EVERY_MS, now); } };
  let sending = false;
  try {
    // notes are the first thing to stop when the key runs low: wakes keep the floor to themselves
    if ((await d.conn.getBalance(d.admin.publicKey, "confirmed")) < 2 * cfg.minAdminLamports) { uncharge(); return false; }
    sending = true;
    await d.send(d.conn, warmFeedTx(d.ids.program, d.ids.set, d.admin.publicKey, event), [d.admin]);
    return true;
  } catch (e) {
    if (!sending || failure(e) === "unsent" || failure(e) === "refused") uncharge();
    console.error(`[lean-feeds] warm note failed: ${(e as Error)?.name ?? "error"}`);
    return false;
  }
}
/**
 * How a start ended. `rejected` = it landed and failed. `refused` = the node's preflight refused it. `unsent` = it never left (no blockhash, no connection).
 * In these three nothing was made and the charge is given back. `raced` = refused because another server was first; that says nothing about whether starting works.
 * `unknown` = it may still land.
 */
type Outcome = "sent" | "rejected" | "refused" | "unsent" | "raced" | "unknown";
/** charge one start; call the result when it is over */
function start(at: number, ip: string, wake: boolean, feed: string, n: number): (o: Outcome, now: number) => void {
  const charge = { at, ip, wake }, ticket = `${hourOf(at)}:${n}`;
  for (const k of held) if (Number(k.split(":")[0]) < hourOf(at)) held.delete(k);
  for (const [k, m] of mine) if (at - m.at >= WAKE_EVERY_MS) mine.delete(k);
  made.push(charge); held.add(ticket); mine.set(feed, { at }); pending++; seenNow = null;
  return (o, now) => {
    pending--;
    if (o === "sent") { rejections = 0; refused.clear(); }
    if (o === "refused" || o === "unsent") rest(feed, now + FEED_REST_MS, now);
    if (o === "unknown") mine.set(feed, { at, failed: true });
    else if (o !== "sent") { made.splice(made.indexOf(charge), 1); mine.delete(feed); held.delete(ticket); }
    if (o === "rejected" && ++rejections >= MAX_REJECTIONS) pausedUntil = now + PAUSE_MS;
    if (o === "refused" && refused.add(feed).size >= MAX_REJECTIONS) refusedUntil = now + REFUSED_PAUSE_MS;
  };
}
/** what a failed send says about the transaction */
function failure(e: unknown): Outcome {
  const x = e as { name?: string; message?: string } | undefined;
  if (x?.name === "ServerSignatureExecutionError") return "rejected";
  // web3.js when the node refuses it before sending it on (preflight)
  if (/Transaction simulation failed/.test(x?.message ?? "") && !/already been processed/i.test(x?.message ?? "")) return "refused";
  return x?.name === "ServerTxNotSentError" ? "unsent" : "unknown";
}

async function accountsOf(conn: Connection, keys: PublicKey[]): Promise<boolean[]> {
  const out: boolean[] = [];
  for (let i = 0; i < keys.length; i += 100) out.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")).map(isAllocated));
  return out;
}
const bucketOf = (at: number): number => Math.floor(at / WAKE_EVERY_MS);

/**
 * The feeds that hold a place: pushed now, or started so recently that no price is there yet. Read from the accounts of the set, whatever the log says. "Pushed now" is
 * measured against the newest price of any feed, so pushers that stop do not free the places of the feeds they will come back to; a feed without a market falls behind
 * the others when it goes to sleep. `except` = the feed to be woken: it needs no second place.
 */
async function awakeFeeds(d: Deps, cfg: RuleConfig, now: number, except: string): Promise<Awake> {
  const seen = new Map(seenFeeds(d.ids).map((f) => [f.event.f, now - f.createdAt * 1000]));
  const [accounts, at, said] = await Promise.all([feedAccounts(d.conn, d.ids), d.conn.getSlot("confirmed"), d.places?.() ?? null]);
  const maxFeeds = said?.max ?? cfg.maxFeeds, maxAccounts = said?.accounts ?? cfg.maxAccounts;
  const slot = BigInt(at), newest = accounts.reduce((m, a) => (a.record.publishSlot > m ? a.record.publishSlot : m), 0n);
  const awake = new Set([...seen].filter(([, age]) => age < WAKE_EVERY_MS).map(([f]) => f)), rest: string[] = [];
  for (const { feed, record: { publishSlot: p } } of accounts) {
    // no price yet: the pushers keep a new feed for an hour before it goes to sleep. No memo that says when it was made: it may be new
    if (p === 0n ? (seen.get(feed) ?? 0) < HOUR : newest - p <= STALE_SLOTS && slot - p <= STALL_SLOTS) awake.add(feed);
    if (!awake.has(feed)) rest.push(feed);
  }
  // woken in this hour or the last one and not pushed now: the pushers may be down, and will push it when they are back. Not asked when all of them and an hour of starts would still fit
  const most = awake.size + rest.length + cfg.globalPerHour;
  if (most > maxFeeds || most * TOKEN_ACCOUNTS > maxAccounts) {
    const marks = rest.flatMap((f) => [0, 1].map((back) => deriveHourMark(d.admin.publicKey, new PublicKey(f), hourOf(now) - back)));
    (await accountsOf(d.conn, marks)).forEach((yes, i) => { if (yes) awake.add(rest[i >> 1]!); });
  }
  awake.delete(except);
  // places for tokens of any kind: each may need TOKEN_ACCOUNTS
  const free = (held: ReadonlySet<string>): number => {
    const known = new Map(seenFeeds(d.ids).map((f) => [f.event.f, f.event])), used = [...held].reduce((n, f) => n + accountsOfFeed(known.get(f)), 0);
    return said && !said.room ? 0 : Math.max(0, Math.min(maxFeeds - held.size, Math.floor((maxAccounts - used) / TOKEN_ACCOUNTS)));
  };
  const since = () => { // with what this instance started since
    const out = new Set(awake);
    for (const [f, m] of mine) if (now - m.at < WAKE_EVERY_MS) out.add(f);
    out.delete(except);
    return free(out);
  };
  return { places: free(awake), now: since };
}

/** null = this visitor may start a feed now */
function personal(cfg: RuleConfig, ip: string, now: number): RegisterResult | null {
  if (rejections >= MAX_REJECTIONS && (now < pausedUntil || pending > 0)) return unavailable(NOT_WORKING);
  if (refused.size >= MAX_REJECTIONS && (now < refusedUntil || pending > 0)) return unavailable(BUSY);
  while (made.length && now - made[0]!.at >= HOUR) made.shift();
  const own = ofCaller(made, ip);
  if (own.length < cfg.perIpPerHour) return null;
  return { status: "limited", error: `You can start ${cfg.perIpPerHour} price feeds an hour.`, retryAfterSec: Math.max(1, Math.ceil((own[0]!.at + HOUR - now) / 1000)) };
}
/**
 * The ticket to start with, or why not. Reads nothing: the caller charges in the same synchronous step.
 *
 * The tickets are the hard limit (RuleConfig.globalPerHour). The capacity is a count of what the reads show: a feed that had no price for a while, or a node that is behind in
 * one of the two reads, can make it too low. The pushers then leave out the feeds without a market that are over it.
 *
 * With reads that agree, servers that look at the same moment cannot pass the capacity together, because a start may only use one of the lowest W tickets the chain shows free, W = the places the
 * chain shows free. Say N new feeds start from one state with W places, each server having seen some of the others (s) or not. The one with the highest ticket had fewer
 * than W - s free tickets below its own, and the other N - 1 starts are all below: N - 1 - s < W - s, so N <= W. Tickets this instance holds are left out AFTER that
 * window is taken: one of them may belong to a feed that has its place already, and must not push the window up.
 */
function ticketFor(cfg: RuleConfig, ip: string, taken: boolean[], awake: Awake, now: number, wake: boolean): RegisterResult | number {
  const no = personal(cfg, ip, now);
  if (no) return no;
  const hour = hourOf(now), first = wake ? cfg.wakesPerHour : cfg.globalPerHour, free = taken.flatMap((yes, n) => (yes ? [] : [n])), ours = (n: number) => held.has(`${hour}:${n}`), retryAfterSec = Math.max(1, Math.ceil(((hour + 1) * HOUR - now) / 1000));
  if (wake && cfg.oneWakeEach && ofCaller(made, ip).some((m) => m.wake && hourOf(m.at) === hour)) return { status: "limited", error: ONE_WAKE, retryAfterSec };
  if (free.every((n) => ours(n) || n >= first)) return { status: "limited", error: MANY, retryAfterSec };
  // the rest of a busy hour is for people who have not started one in it
  const used = taken.filter((yes, n) => yes || ours(n)).length;
  if (used >= cfg.oneEachFrom && ofCaller(made, ip).some((m) => hourOf(m.at) === hour)) return { status: "limited", error: ONE_EACH, retryAfterSec };
  if (awake.now() <= 0) return full;
  const places = awake.places, offer = free.slice(0, places).filter((n) => !ours(n) && n < first);
  // the tickets start again every hour: starts of the last seconds before it, which a node that is behind does not show yet, took none of these. Up to an hour of them and an hour of new ones can come together
  if (places < 2 * cfg.globalPerHour && now - hour * HOUR < TURN_MS) return unavailable(BUSY);
  return offer.length ? offer[randomInt(offer.length)]! : unavailable(BUSY);
}

/** what one start takes from the admin key at most: a ticket, a wake's three marks and the fees */
const startCost = (rentLamports: number): number => 4 * rentLamports + 10_000;
async function affords(d: Deps, cfg: RuleConfig, rentLamports: number): Promise<boolean> {
  if ((await d.conn.getBalance(d.admin.publicKey, "confirmed")) - startCost(rentLamports) >= cfg.minAdminLamports) return true;
  console.error("[lean-feeds] the feed admin key is low on SOL: no feed is started");
  return false;
}
const ticketsOf = (d: Deps, cfg: RuleConfig, hour: number): Promise<boolean[]> => accountsOf(d.conn, Array.from({ length: cfg.globalPerHour }, (_, n) => deriveTicket(d.admin.publicKey, d.ids.set, hour, n)));
/** what the chain says about starting now, for quotes: many people look at tokens, so it is read once in a while */
let seenNow: { at: number; what: Promise<{ paid: boolean; taken: boolean[]; awake: Awake }> } | null = null;
export const QUOTE_LOOK_MS = 5_000;
/**
 * Said with the quote, before anybody pays: why this visitor could not have a feed started now. null = it can. "Busy, in half a minute" is no reason: the launch asks again by itself.
 * Nothing is held for whoever asks (asking is free, so a few askers would hold everything): somebody else can still be faster.
 */
async function refusalNow(d: Deps, cfg: RuleConfig, ip: string, now: number, wake: boolean): Promise<RegisterResult | null> {
  const wait = (r: RegisterResult): RegisterResult | null => (r.status === "unavailable" && r.error === BUSY ? null : r), no = personal(cfg, ip, now);
  if (no) return wait(no);
  if (!seenNow || now - seenNow.at >= QUOTE_LOOK_MS || hourOf(seenNow.at) !== hourOf(now)) {
    const look = { at: now, what: (async () => {
      const paid = await affords(d, cfg, await d.conn.getMinimumBalanceForRentExemption(TICKET_SIZE)), taken = await ticketsOf(d, cfg, hourOf(now));
      return { paid, taken, awake: await awakeFeeds(d, cfg, now, "") };
    })() };
    seenNow = look;
    look.what.catch(() => { if (seenNow === look) seenNow = null; });
  }
  const { paid, taken, awake } = await seenNow.what;
  if (!paid) return unavailable(NOT_WORKING);
  const n = ticketFor(cfg, ip, taken, awake, now, wake), woke = wake && typeof n === "number" ? await wokeOne(d, cfg, ip, now) : null;
  if (woke) return woke;
  return typeof n === "number" ? null : wait(n);
}

/** has this caller had their wake of this hour, from any server? */
async function wokeOne(d: Deps, cfg: RuleConfig, ip: string, now: number): Promise<RegisterResult | null> {
  const caller = cfg.oneWakeEach ? callerOf(d.admin, ip) : null, hour = hourOf(now);
  return caller && (await accountsOf(d.conn, [deriveCallerMark(d.admin.publicKey, caller, hour)]))[0] ? { status: "limited", error: ONE_WAKE, retryAfterSec: Math.max(1, Math.ceil(((hour + 1) * HOUR - now) / 1000)) } : null;
}

/** places that are free: as the chain shows it, and with what this instance started since */
interface Awake { places: number; now: () => number }
interface Start { feed: string; ip: string; /** a feed that exists, and not a new one */ wake: boolean; /** the transaction, its signers, and the addresses it allocates besides the ticket */ build: (t: Ticket, at: number) => { tx: Transaction; signers: Signer[]; marks?: PublicKey[] }; /** no longer needed */ done?: (at: number) => Promise<boolean>; /** what happened to the feed when the send failed */ landed?: () => Promise<boolean> }
type Started = { signature: string; at: number } | { no: RegisterResult } | { done: true } | { error: unknown };
/** count, charge and send one start (a creation or a wake) */
async function startFeed(d: Deps, cfg: RuleConfig, s: Start): Promise<Started> {
  const clock = d.now ?? Date.now, { conn, ids, admin } = d;
  const rentLamports = await conn.getMinimumBalanceForRentExemption(TICKET_SIZE);
  for (let tries = 1; ; tries++) {
    // other mints ran while we were reading: count again now, and charge in the same synchronous step as the last check
    const at = clock(), hour = hourOf(at);
    if (await s.done?.(at)) return { done: true };
    if (rests(s.feed, at)) return { no: unavailable(BUSY) };
    const woke = s.wake ? await wokeOne(d, cfg, s.ip, at) : null;
    if (woke) return { no: woke };
    // the tickets before the feeds: a start seen in the first is then in the second too
    const [taken, paid] = await Promise.all([ticketsOf(d, cfg, hour), affords(d, cfg, rentLamports)]);
    if (!paid) return { no: unavailable(NOT_WORKING) };
    const n = ticketFor(cfg, s.ip, taken, await awakeFeeds(d, cfg, at, s.feed), at, s.wake);
    if (typeof n !== "number") return { no: n };
    const { tx, signers, marks = [] } = s.build({ hour, n, rentLamports }, at), over = start(at, s.ip, s.wake, s.feed, n);
    let outcome: Outcome = "unknown";
    try {
      const signature = await d.send(conn, tx, signers);
      outcome = "sent";
      return { signature, at };
    } catch (error) {
      outcome = failure(error);
      if (await s.landed?.().catch(() => false)) { outcome = "unknown"; return { done: true }; }
      if (outcome === "rejected" || outcome === "refused") {
        const raced = await accountsOf(conn, [deriveTicket(admin.publicKey, ids.set, hour, n), ...marks]).then((a) => a.some(Boolean), () => false);
        if (raced) { outcome = "raced"; if (tries < TICKET_TRIES) continue; }
      }
      return { error };
    } finally {
      over(outcome, clock());
    }
  }
}

/** `quote`: only say what it would take; nothing is sent and nothing is charged */
export async function registerFeed(d: Deps, mint: string, ip: string, quote = false): Promise<RegisterResult> {
  if (quote) return register(d, mint, ip, true);
  // one run per mint at a time, and whoever comes during it shares the next one: a press never waits for more than two, however many there are
  const run = (): Promise<RegisterResult> => {
    const r = register(d, mint, ip, false);
    inflight.set(mint, r);
    r.finally(() => { if (inflight.get(mint) === r && !waiting.has(mint)) inflight.delete(mint); }).catch(() => {});
    return r;
  };
  const going = inflight.get(mint);
  if (!going) return run();
  const next = waiting.get(mint);
  if (!next) {
    const mine = going.catch(() => {}).then(() => { waiting.delete(mint); return run(); });
    waiting.set(mint, mine);
    return mine;
  }
  const r = await next;
  if (r.status === "limited") return registerFeed(d, mint, ip); // that was about the one who started it
  return r.status === "created" || r.status === "woken" ? { ...r, status: "ready", signature: undefined } : r;
}

/** whose owners do not decide anything are not looked at: a pool that we let in by name (by-name.ts) */
const undecided = (mint: string, pools: PoolFact[]): PoolFact[] => pools.filter((p) => !byName(mint, p.pool));
/** the owners of these pools, written on them. false = not all of them in time: the check goes on, and the next question finds its answer. Throws UpstreamError when one cannot be read */
async function lookAtOwners(d: Deps, pools: PoolFact[], until: number): Promise<boolean> {
  const all = Promise.all(pools.map(async (p) => { if (!seenBy(p, await d.owners!.check(p.pool, markOf(p)))) throw new UpstreamError("mainnet RPC: a pool without SOL, USDC or USDT"); })).then(() => true); let late: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([all, new Promise<false>((r) => { late = setTimeout(() => r(false), Math.max(0, until - Date.now())); })]).finally(() => { clearTimeout(late); all.catch(() => {}); });
}
/** judge(), and the owners of the pools that it would read: when one of those can be emptied, the next best is looked at. A string = not known, and why */
async function judgeOwned(d: Deps, f: TokenFacts, cfg: RuleConfig, now: number, until: number): Promise<Verdict | string> {
  for (;;) {
    const v = judge(f, cfg, now), need = d.owners ? unlooked(v, cfg) : [];
    if (!need.length) return v;
    try { if (!(await lookAtOwners(d, need, until))) return CHECKING; } catch (e) { if (e instanceof UpstreamError) return OWNERS_UNREAD; throw e; }
  }
}

async function register(d: Deps, mint: string, ip: string, quote: boolean): Promise<RegisterResult> {
  const now = (d.now ?? Date.now)(), cfg = d.cfg ?? RULES.devnet;
  const { conn, ids, admin } = d;
  const feeds = await readFeedLog(conn, ids, undefined, now);
  const known = feeds.find((f) => f.event.m === mint);
  const key = deriveFeedKey(admin, ids.set, mint);
  const address = known ? new PublicKey(known.event.f) : key.publicKey;
  const account = await conn.getAccountInfo(address, "confirmed");
  if (account && account.owner.equals(ids.program)) {
    // another instance made it moments ago: read the log again before giving up
    const rec = known ?? (await readFeedLog(conn, ids, 0, now)).find((f) => f.event.f === address.toBase58());
    const feed = parseFeed(account.data);
    if (!rec || !feed) return unavailable(feedLogComplete(ids) && !unreadFeeds(ids).includes(address.toBase58()) ? JUST_CREATED : LOADING);
    return existing(d, rec, feed, now, ip, quote);
  }
  // this mint may have a feed under another address, made with an earlier admin key: nothing is created on a part of the list
  if (!feedLogComplete(ids)) return unavailable(LOADING);

  // the caller pays for the account: nothing is sent, or charged to anybody's limit, before the rent is there
  const missing = (await rentFor(conn, FEED_SIZE)) - (account?.lamports ?? 0);
  // the requests kept for launches are for those who have paid: asking is free, so a stranger could use them up
  const [facts] = await collectFacts([mint], d.fetch, [], false, { who: ip, share: !quote && missing <= 0 ? "launch" : "asked" });
  // somebody paid on a quote: a small slip since then does not turn the token away. The servers' own least depth stays
  const until = Date.now() + OWNERS_WAIT_MS, first = await judgeOwned(d, facts!, cfg, now, until);
  if (typeof first === "string") return unavailable(first);
  let v = first;
  if (v.status !== "ok" && missing <= 0) {
    const slack = await judgeOwned(d, facts!, { ...cfg, minLiquidityUsd: cfg.minLiquidityUsd * PAID_SLACK, minQuoteSideUsd: Math.max(SERVERS_SIDE_USD, cfg.minQuoteSideUsd * PAID_SLACK), stayOne: cfg.stayOne * PAID_SLACK, stayThree: cfg.stayThree * PAID_SLACK }, now, until);
    if (typeof slack === "string") return unavailable(slack);
    if (slack.status !== "ok") return { status: "refused", reasons: [...v.reasons, paidLine(account!.lamports)] }; // said with the floor that a quote has
    v = slack;
  }
  if (v.status !== "ok") return { status: "refused", reasons: v.reasons };
  const terms: Terms = { oiCapUsd: v.oiCapUsd, ...(v.testOnly ? { testOnly: v.testOnly } : {}), spreadBps: await spreadFor(d, mint, v), priceUsd: v.pools[0]?.priceUsd ?? null };
  const event: FeedEvent = {
    pf: 1, op: "feed", f: key.publicKey.toBase58(), m: mint, s: feedSymbol(facts!.symbol, mint), d: facts!.spl!.decimals, u: v.unitExp!,
    p: v.pools.map((p) => [p.dex, p.pool, p.quote]), t: v.tier!, g: v.flags,
  };
  if (quote) {
    const no = await refusalNow(d, cfg, ip, now, false);
    if (no) return no;
    d.warm?.(event);
  }
  if (quote || missing > 0) return { status: "unfunded", lamports: Math.max(0, missing), ...view(event), ...terms };
  // somebody already over a limit costs no further reads; the check that counts is the one at the charge
  const early = personal(cfg, ip, now);
  if (early) return early;
  const r = await startFeed(d, cfg, {
    feed: event.f, ip, wake: false,
    build: (ticket) => ({ tx: createFeedTx({ ticket, program: ids.program, set: ids.set, admin: admin.publicKey, feed: key, event, capUsd: BigInt(v.oiCapUsd) * 1_000_000n }), signers: [admin, key] }),
    // the send may have landed anyway, or another instance won the race
    landed: async () => !!(await conn.getAccountInfo(key.publicKey, "confirmed"))?.owner.equals(ids.program),
  });
  if ("no" in r) return r.no;
  if ("done" in r) {
    const rec = (await readFeedLog(conn, ids, 0, (d.now ?? Date.now)())).find((f) => f.event.f === event.f);
    return rec ? { status: "ready", ...view(rec.event), ...terms } : unavailable(JUST_CREATED);
  }
  if ("error" in r) {
    console.error(`[lean-feeds] feed creation failed: ${(r.error as Error)?.name ?? "error"}`);
    return unavailable("The price feed could not be created. Try again shortly.");
  }
  rememberFeed(ids, event, Math.floor(r.at / 1000));
  return { status: "created", ...view(event), ...terms, signature: r.signature };
}

/** the spread offered first; the day's range is asked for only when the age alone does not settle it */
async function spreadFor(d: Deps, mint: string, v: Pick<Verdict, "ageHours" | "pools"> | null): Promise<number> {
  const newAge = (d.cfg ?? RULES.devnet).newAgeHours, age = v?.ageHours ?? null, pool = v?.pools[0]?.pool;
  const swing = pool && age !== null && age >= newAge ? await daySwing(pool, mint, d.fetch, (d.now ?? Date.now)()).catch(() => null) : null;
  return proposedSpreadBps(age, swing, newAge);
}

const DRY = `This token's price feed reads pools of which too many hold less than ${usd(SERVERS_SIDE_USD)} on a side now, and a feed keeps its pools for good. So thin a pool is pushed for next to nothing, so this token cannot get a new market for now.`;
/** The pools that decide the feed's price are too thin: one of one, one of two (they have to agree), two of three (the middle one counts). A pool with too little on a side is pushed for next to nothing. One that is not among the token's 30 deepest has next to nothing */
const isDry = (e: FeedEvent, pools: TokenFacts["pools"]): boolean => kept(e, pools).length < Math.floor(e.p.length / 2) + 1;
/** a pool with nothing in it at all: the price servers say nothing for the whole token then, also when the others are good. A feed that is pushed now shows that it is not so */
const isEmpty = (e: FeedEvent, pools: TokenFacts["pools"]): boolean => e.p.some(([, at]) => !pools.some((p) => p.pool === at && Math.min(p.quoteSideUsd, p.tokenSideUsd ?? Infinity) > 0));
const EMPTY = "One of the pools that this token's price feed reads is empty now, and a feed keeps its pools for good. Its price servers say nothing then, so this token cannot get a new market for now.";
/** the feed's pools that hold enough on both sides */
const kept = (e: FeedEvent, pools: TokenFacts["pools"]): TokenFacts["pools"] =>
  pools.filter((p) => e.p.some(([, at]) => p.pool === at) && Math.min(p.quoteSideUsd, p.tokenSideUsd ?? Infinity) >= SERVERS_SIDE_USD);
/** no new market on a feed, asleep or running, while the pools it reads give no price (two apart; of three the servers take the middle one), or one away from where most of the token's pool money is */
function isApart(e: FeedEvent, f: TokenFacts, cfg: RuleConfig, now: number): boolean {
  const own = f.pools.filter((p) => e.p.some(([, at]) => p.pool === at)).map((p) => p.priceUsd).sort((a, b) => a - b), n = own.length;
  if (!n || (n === 2 && apart(own[0]!, own[1]!, cfg.maxDisagreement))) return n > 0;
  const price = n === 2 ? (own[0]! + own[1]!) / 2 : own[(n - 1) >> 1]!, { ref } = ownPrice(f.pools.filter((p) => p.dex !== "md"), cfg, now);
  return !!ref && apart(price, ref.priceUsd, cfg.maxDisagreement);
}
/** the pools the feed keeps for good, as far as they can be listed: what its cap is counted over */
const listedOf = (e: FeedEvent, pools: TokenFacts["pools"]): TokenFacts["pools"] => pools.filter((p) => p.dex !== "md" && e.p.some(([, at]) => p.pool === at));
/** more than the feed can do without of its pools can be emptied by one owner or by three: one of one, one of two, two of three. null = no, or nobody has looked */
export function emptiable(e: FeedEvent, pools: readonly PoolFact[], stays: (pool: string) => Stays | undefined): string | null {
  const own = e.p.filter(([dex]) => dex !== "md"), bad = own.flatMap(([, at]) => { const p = { ...(pools.find((x) => x.pool === at) ?? ({ pool: at } as PoolFact)), stays: stays(at), ...(byName(e.m, at) ? { byName: true as const } : {}) }; return canBeEmptied(p, KEPT_STAYS) ? [p] : []; });
  return bad.length && own.length - bad.length < Math.floor(own.length / 2) + 1 ? `${emptiedBy(bad[0]!, KEPT_STAYS)} A price feed keeps its pools for good, so this token cannot get a new market for now.` : null;
}
const APART = "The pools that this token's price feed reads are more than 2% from the token's price in its other pools, or from each other, right now, so a market would start at the wrong one. Try again later.";
/** a running feed's price that is this far from the token's own pools is not one to start a market at. More than the 2% between pools: what the pools say here can be a minute old, and a token moves */
export const FEED_OFF = 0.05;
/**
 * a token whose feed runs is not held up by the token services: this long, then what our own price servers wrote on the chain is the answer. Longer than a look ever waits for its turn (collect.ts
 * FACTS_PACE_MS), or whoever uses the turns up would make every look too late
 */
export const LIVE_WAIT_MS = 6_000;
/** The last look at a feed refused it: for this long a look that fails does not turn that into a yes. By the feed's address, so there are never more than there are feeds */
export const REFUSED_KEPT_MS = 5 * 60_000;
const refusals = new Map<string, { until: number; reasons: string[] }>();
const OWN_BUSY = "You have looked at many tokens in the last minute, so this one cannot be checked now. Try again in a minute.";
/** as old may the look at the pools be that a running feed is refused by */
const AT_ONCE_MS = 5_000;
type Judged = ReturnType<typeof judge> & { no: string[] | null; own: ReturnType<typeof capFor>; priceUsd: number | null };
const OFF = "This token's price feed is more than 5% from the price in its pools right now, so a market would start at the wrong one. Try again in a few minutes.";
/**
 * An existing feed: checked again before another market is built on it, with half the liquidity floor (a token near the floor must not flip between yes and no). A token
 * that collapsed since is refused; markets already on the feed keep it. A lookup that fails says nothing about the token. A feed that runs needs none: its price and the most that may be open
 * on it today stand on the chain, written every few seconds by the price servers, which read the pools themselves. So nobody can stop a quote or a launch on it by using up a service. Nor get a
 * yes by it: who has used up a share of their own is told to try again, and what the last look refused stays refused for some minutes.
 * One that sleeps is woken only on the same fresh facts a new feed needs.
 */
async function existing(d: Deps, rec: LogFeed, account: FeedRecord, now: number, ip: string, quote: boolean): Promise<RegisterResult> {
  const { publishSlot } = account, began = Date.now();
  const e = rec.event, cfg = d.cfg ?? RULES.devnet, feed = new PublicKey(e.f);
  // a feed that is pushed now has the price the programs will check the cap against; an outside price is only for one that is not
  const slot = BigInt(await d.conn.getSlot("confirmed")), live = publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS, says = live && account.limPrice > 0n;
  // half the floor, and half the room above what the servers need: a token near either must not flip between yes and no
  // The pools' prices here are one read, kept for a minute, and for next to nothing anybody can push one pool 2% off for a moment. The price servers hold a running feed's pools to that all the time: its own price is judged, by FEED_OFF
  const half = { ...cfg, minLiquidityUsd: cfg.minLiquidityUsd / 2, minQuoteSideUsd: (cfg.minQuoteSideUsd + SERVERS_SIDE_USD) / 2, ...(says ? { maxDisagreement: FEED_OFF } : {}), ...KEPT_STAYS };
  const most = Number(account.capUsd / 1_000_000n), chainPrice = Number(account.limPrice) * 10 ** e.u; let ownBusy = false;
  const look = (ttl?: number): Promise<Judged | null> => collectFacts([e.m], d.fetch, [], false, { who: ip, now: says, ttl }).then(async ([f]) => {
    if (f!.unchecked) return null;
    const pools = f!.pools, /* all the pools that the feed reads, also one that the lists of pools leave out today */ mine = e.p.filter(([dex]) => dex !== "md").map(([, at]) => pools.find((p) => p.pool === at) ?? ({ pool: at } as PoolFact));
    if (d.owners && !(await lookAtOwners(d, undecided(e.m, mine), Date.now() + OWNERS_WAIT_MS))) return null;
    const held = emptiable(e, pools, (at) => mine.find((p) => p.pool === at)?.stays), v = judge(f!, half, now), own = capFor(listedOf(e, pools), cfg), price = ownPrice(pools.filter((p) => p.dex !== "md"), half, now).ref?.priceUsd ?? null;
    // whoever asks would pay, or wait three minutes, for a price that cannot come; and a feed that runs is at whatever price its pools have: a market would start at that one
    const bare = held ? judge({ ...f!, pools: pools.map((p) => ({ ...p, stays: undefined })) }, half, now) : v, other = bare.status === "refused" ? bare.reasons : isDry(e, pools) ? [DRY] : isEmpty(e, pools) && !live ? [EMPTY] : !says && isApart(e, f!, half, now) ? [APART] : Math.min(own.oiCapUsd, most) < LEAST_MARKET_CAP_USD ? [TOO_LITTLE]
      : says && price && apart(chainPrice, price, FEED_OFF) ? [OFF] : null, no = held ? [held, ...(other ?? [])] : other;
    // the feed's price is of this second, and what the pools were at a minute ago says nothing against it: before a running feed is refused they are looked at once more, now
    if (says && no && ttl === undefined) return look(AT_ONCE_MS);
    // also when nobody waits for this answer any more. What the owners say is not remembered here: they are asked anew each time, also when the token services are away. What else refused it is
    if (other) refusals.set(e.f, { until: now + REFUSED_KEPT_MS, reasons: other }); else refusals.delete(e.f);
    return { ...v, no, own, priceUsd: listedOf(e, pools)[0]?.priceUsd ?? f!.jupPriceUsd ?? null };
  });
  const looked = look().catch((x: unknown) => { ownBusy = x instanceof UpstreamError && !!x.own; return null; });
  let late: ReturnType<typeof setTimeout> | undefined;
  const v = says ? await Promise.race([looked, new Promise<null>((r) => { late = setTimeout(() => r(null), LIVE_WAIT_MS); })]).finally(() => clearTimeout(late)) : await looked;
  if (!v && ownBusy) return unavailable(OWN_BUSY);
  const last = v || !says ? null : refusals.get(e.f), no = v ? v.no : last && now < last.until ? last.reasons : null;
  // the look came too late, or failed: the owners are asked for alone, which takes none of the token services. Without their answer there is no yes
  if (d.owners && !v && !no) {
    const own = e.p.filter(([dex]) => dex !== "md").map(([, at]) => ({ pool: at }) as PoolFact);
    try { if (!(await lookAtOwners(d, undecided(e.m, own), began + OWNERS_WAIT_MS))) return unavailable(CHECKING); } catch (x) { if (x instanceof UpstreamError) return unavailable(OWNERS_UNREAD); throw x; }
    const held = emptiable(e, own, (at) => own.find((p) => p.pool === at)?.stays); if (held) return { status: "refused", reasons: [held] };
  }
  if (v?.status === "refused") return { status: "refused", reasons: v.no ?? v.reasons };
  if (!v && !quote && !says) return unavailable("This token cannot be checked right now. Try again shortly.");
  // Cap from what the feed's own pools hold and trade today. If that cannot be read: a running feed's own cap is of today, for a sleeping one only the test floor is known. Never above the cap on the feed itself: the programs hold every market to that one
  const floor = { oiCapUsd: cfg.leastCapUsd, ...(cfg.leastCapUsd ? { testOnly: true as const } : {}) }, today = v ? v.own : says && most > cfg.leastCapUsd ? { oiCapUsd: most } : floor;
  const terms: Terms = { oiCapUsd: Math.min(today.oiCapUsd, most), ...(today.testOnly && today.oiCapUsd <= most ? { testOnly: today.testOnly } : {}), spreadBps: await spreadFor(d, e.m, v), priceUsd: says ? chainPrice : v?.priceUsd ?? null };
  const ready: RegisterResult = { status: "ready", ...view(e), ...terms };
  if (!live && (await d.places?.())?.waiting.has(e.f)) return full; // awake, but over the servers' limit: no price would come
  if (no) return { status: "refused", reasons: no };
  // no floor where the money is real: a cap under the smallest order's is no market
  if (terms.oiCapUsd < LEAST_MARKET_CAP_USD) return unavailable("This token cannot be checked right now. Try again shortly.");
  if (live) return ready;
  // creation counts as a wake, and at most one wake per feed per 5 min
  const recent = (at: number) => { const m = mine.get(e.f); return at - Math.max(m && !m.failed ? m.at : 0, rec.createdAt * 1000) < WAKE_EVERY_MS; };
  if (recent(now)) return ready;
  const caller = cfg.oneWakeEach ? callerOf(d.admin, ip) : null, marksAt = (at: number) => [deriveWakeMark(d.admin.publicKey, feed, bucketOf(at)), deriveHourMark(d.admin.publicKey, feed, hourOf(at))], callerAt = (at: number) => (caller ? [deriveCallerMark(d.admin.publicKey, caller, hourOf(at))] : []);
  // their own wake of this hour was for this very feed: it is awake as far as anybody can make it, and its price comes with the servers
  if (caller && (await accountsOf(d.conn, [marksAt(now)[1]!, ...callerAt(now)])).every(Boolean)) return ready;
  if (quote) return (await refusalNow(d, cfg, ip, now, true)) ?? { status: "asleep", ...view(e), ...terms };
  if (!feedLogComplete(d.ids)) return unavailable(LOADING);
  const early = personal(cfg, ip, now);
  if (early) return early;
  let firstInHour = true;
  // a wake costs the same as a new feed, or old mints would be a way around the limits
  const r = await startFeed(d, cfg, {
    feed: e.f, ip, wake: true,
    build: (ticket, at) => ({ tx: wakeFeedTx(d.ids.program, d.ids.set, d.admin.publicKey, feed, ticket, bucketOf(at), firstInHour, caller), signers: [d.admin], marks: [...marksAt(at).slice(0, firstInHour ? 2 : 1), ...callerAt(at)] }),
    done: async (at) => { const [now5, hour] = await accountsOf(d.conn, marksAt(at)); firstInHour = !hour; return recent(at) || now5!; }, // another instance woke it
  });
  if ("no" in r) return r.no;
  if ("done" in r) return ready;
  if ("error" in r) return unavailable("The price feed could not be woken. Try again shortly.");
  return { status: "woken", ...view(e), ...terms, signature: r.signature };
}
