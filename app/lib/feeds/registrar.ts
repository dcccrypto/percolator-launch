/**
 * Feed registrar (POST /api/lean/feeds): one PushFeed feed per mint, signed and paid by the server's feed-admin key, devnet only. Idempotent: the log is asked for
 * the mint first, and the feed key is derived from the admin key and the mint, so two requests (or two instances) can only ever make the same account.
 * The key is never logged or returned.
 */
import { createHmac, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, type Connection, type Signer, type Transaction } from "@solana/web3.js";
import { collectFacts, feedSymbol, type Fetch } from "./collect";
import { judge, RULES, type RuleConfig } from "./rules";
import { displaySymbol, type Flag, type FeedEvent, type Tier } from "./user-policy";
import { createFeedTx, FEED_SIZE, parseFeed, wakeFeedTx } from "./pushfeed";
import { chainStarts, feedLogComplete, knownFeeds, readFeedLog, rememberFeed, resolveWakes, wokenOnChain, type Ids, type LogFeed } from "./feed-log";

export const ADMIN_ENV = "LEAN_FEED_ADMIN_KEYPAIR";
export const ADMIN_FILE_ENV = "LEAN_FEED_ADMIN_KEYPAIR_FILE";
export const PROGRAM_ENV = "LEAN_PUSHFEED_PROGRAM";
export const SET_ENV = "LEAN_PUSHFEED_SET";
/** a feed with no quorum for this long is not being pushed */
export const STALE_SLOTS = 150n;
export const WAKE_EVERY_MS = 5 * 60_000;
/** this many rejected transactions in a row: nothing is sent for PAUSE_MS, then one is tried at a time until one succeeds */
export const MAX_REJECTIONS = 3;
export const PAUSE_MS = 10 * 60_000;
const HOUR = 3_600_000;
const NOT_WORKING = "Starting price feeds is not working right now. Try again in 10 minutes.";
const LOADING = "The list of price feeds is still loading. Try again in a few seconds.";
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

export type RegisterResult =
  | ({ status: "created" | "ready" | "woken"; oiCapUsd: number; signature?: string } & FeedView)
  | { status: "refused"; reasons: string[] }
  | { status: "limited"; error: string; retryAfterSec: number }
  | { status: "unavailable"; error: string };
const unavailable = (error: string): RegisterResult => ({ status: "unavailable", error });
export const NOT_HERE = "not available on this deployment";

export interface Deps {
  conn: Connection; admin: Keypair; ids: Ids; send: (conn: Connection, tx: Transaction, signers: Signer[]) => Promise<string>;
  fetch?: Fetch; cfg?: RuleConfig; now?: () => number;
}

/** feeds this instance started (created or woken). The chain shows these and everybody else's: the two are joined by signature, see `limited` */
const made: { at: number; ip: string; signature?: string }[] = [];
const lastWake = new Map<string, number>();
const inflight = new Map<string, Promise<RegisterResult>>();
/** feeds being started (created or woken) right now, and ever: a count of awake feeds read a moment ago plus the starts since then is never too low */
let pending = 0, starts = 0;
let rejections = 0, pausedUntil = 0;
export function resetRegistrar(): void { made.length = 0; lastWake.clear(); inflight.clear(); pending = 0; starts = 0; rejections = 0; pausedUntil = 0; }
/** how a start ended. `rejected` = the chain or its simulation refused the transaction: nothing was made, the slot is given back. Neither field set = unknown */
interface Outcome { sent?: boolean; rejected?: boolean; signature?: string }
/** charge one start; call the result when it is over */
function start(at: number, ip: string): (o: Outcome, now: number) => void {
  const charge: (typeof made)[number] = { at, ip };
  made.push(charge); pending++; starts++;
  return (o, now) => {
    pending--;
    if (o.signature) charge.signature = o.signature;
    if (o.sent) rejections = 0;
    if (o.rejected) {
      made.splice(made.indexOf(charge), 1);
      if (++rejections >= MAX_REJECTIONS) pausedUntil = now + PAUSE_MS;
    }
  };
}
/** what a failed send says about the transaction */
function failure(e: unknown): Outcome {
  const x = e as { name?: string; message?: string; signature?: string } | undefined;
  // the second is web3.js when the node refuses it before sending it on (preflight)
  const rejected = x?.name === "ServerSignatureExecutionError" || /Transaction simulation failed/.test(x?.message ?? "");
  return rejected ? { rejected } : { signature: x?.signature || undefined };
}

const full = (cfg: RuleConfig) => unavailable(`All ${cfg.maxFeeds} price feeds that can run at once are in use. Try again in an hour: feeds without a market stop on their own.`);
/** the log and who signed its wakes, as fresh as they can be */
async function catchUp(d: Deps, now: number): Promise<void> {
  await readFeedLog(d.conn, d.ids, 0, now);
  await resolveWakes(d.conn, d.ids, d.admin.publicKey, now);
}
/** feeds that are being pushed now. A feed without a market goes to sleep, so unused ones never fill the capacity for good. Read only when the log alone could reach the limit. */
async function awakeFeeds(conn: Connection, cfg: RuleConfig, ids: Ids, now: number): Promise<() => number> {
  // the list and the starts under way are taken in one step, after every outside lookup: a creation is in one of them
  const feeds = knownFeeds(ids), woken = wokenOnChain(ids), base = pending - starts, upTo = (n: number) => () => n + base + starts;
  if (feeds.length + pending < cfg.maxFeeds) return upTo(feeds.length);
  const slot = BigInt(await conn.getSlot("confirmed"));
  let n = 0;
  for (let i = 0; i < feeds.length; i += 100) {
    const part = feeds.slice(i, i + 100), infos = await conn.getMultipleAccountsInfo(part.map((f) => new PublicKey(f.event.f)), "confirmed");
    part.forEach((f, j) => {
      const publishSlot = (infos[j] && parseFeed(infos[j]!.data)?.publishSlot) || 0n;
      // just created or just woken: the pushers have not posted yet, it counts
      if ((publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS) || now - Math.max(lastWake.get(f.event.f) ?? 0, woken.get(f.event.f) ?? 0, f.createdAt * 1000) < WAKE_EVERY_MS) n++;
    });
  }
  return upTo(n);
}

/** null = a creation or a wake is allowed now. Reads only; `made` is charged by the caller in the same synchronous step. */
function limited(cfg: RuleConfig, ip: string, ids: Ids, awake: () => number, now: number): RegisterResult | null {
  if (rejections >= MAX_REJECTIONS && (now < pausedUntil || pending > 0)) return unavailable(NOT_WORKING);
  while (made.length && now - made[0]!.at >= HOUR) made.shift();
  const after = (oldest: number) => Math.max(1, Math.ceil((oldest + HOUR - now) / 1000));
  const mine = made.filter((m) => m.ip === ip);
  if (mine.length >= cfg.perIpPerHour) return { status: "limited", error: `You can start ${cfg.perIpPerHour} price feeds an hour. Try again later.`, retryAfterSec: after(mine[0]!.at) };
  // the chain's starts of the last hour, plus our own that it does not show yet
  const chain = chainStarts(ids, now);
  const times = [...chain.values(), ...made.filter((m) => !m.signature || !chain.has(m.signature)).map((m) => m.at)];
  if (times.length >= cfg.globalPerHour) return { status: "limited", error: "Many price feeds are being created right now. Try again later.", retryAfterSec: after(Math.min(...times)) };
  if (awake() >= cfg.maxFeeds) return full(cfg);
  return null;
}

export async function registerFeed(d: Deps, mint: string, ip: string): Promise<RegisterResult> {
  // one request per mint at a time: the next one then finds the feed and reports it ready
  while (inflight.has(mint)) await inflight.get(mint)!.catch(() => {});
  const run = register(d, mint, ip);
  inflight.set(mint, run);
  try { return await run; } finally { inflight.delete(mint); }
}

async function register(d: Deps, mint: string, ip: string): Promise<RegisterResult> {
  const clock = d.now ?? Date.now, now = clock(), cfg = d.cfg ?? RULES.devnet;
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
    if (!rec || !feed) return unavailable(feedLogComplete(ids) ? JUST_CREATED : LOADING);
    return existing(d, rec, feed.publishSlot, now, ip);
  }
  // the limits are counted from the log: nothing is created on a part of it
  if (!feedLogComplete(ids)) return unavailable(LOADING);
  await resolveWakes(conn, ids, admin.publicKey, now);

  const [facts] = await collectFacts([mint], d.fetch);
  const v = judge(facts!, cfg, now);
  if (v.status !== "ok") return { status: "refused", reasons: v.reasons };
  // somebody already over a limit costs no further reads; the check that counts is the one at the charge
  const early = limited(cfg, ip, ids, () => 0, now);
  if (early) return early;
  const rentLamports = await conn.getMinimumBalanceForRentExemption(FEED_SIZE);
  const event: FeedEvent = {
    pf: 1, op: "feed", f: key.publicKey.toBase58(), m: mint, s: feedSymbol(facts!.symbol, mint), d: facts!.spl!.decimals, u: v.unitExp!,
    p: v.pools.map((p) => [p.dex, p.pool, p.quote]), t: v.tier!, g: v.flags,
  };
  const tx = createFeedTx({ program: ids.program, set: ids.set, admin: admin.publicKey, feed: key, event, rentLamports, prefunded: account?.lamports });
  // other mints ran while we were reading: count again now, and charge in the same synchronous step as the last check
  const at = clock();
  await catchUp(d, at);
  const no = limited(cfg, ip, ids, await awakeFeeds(conn, cfg, ids, at), at);
  if (no) return no;
  const done = start(at, ip);
  let outcome: Outcome = {};
  try {
    const signature = await d.send(conn, tx, [admin, key]);
    outcome = { sent: true, signature };
    rememberFeed(ids, event, Math.floor(at / 1000), signature);
    lastWake.set(event.f, at); // a new feed is awake
    return { status: "created", ...view(event), oiCapUsd: v.oiCapUsd, signature };
  } catch (e) {
    // the send may have landed anyway, or another instance won the race
    const after = await conn.getAccountInfo(key.publicKey, "confirmed").catch(() => undefined);
    if (after?.owner.equals(ids.program)) {
      outcome = { signature: failure(e).signature };
      const rec = (await readFeedLog(conn, ids, 0, at)).find((f) => f.event.f === event.f);
      if (rec) return { status: "ready", ...view(rec.event), oiCapUsd: v.oiCapUsd };
      return unavailable(JUST_CREATED);
    }
    outcome = failure(e);
    console.error(`[lean-feeds] feed creation failed: ${(e as Error)?.name ?? "error"}`);
    return unavailable("The price feed could not be created. Try again shortly.");
  } finally {
    done(outcome, clock());
  }
}

/**
 * An existing feed: checked again before another market is built on it, with half the liquidity floor (a token near the floor must not flip between yes and no). A token
 * that collapsed since is refused; markets already on the feed keep it. A lookup that fails says nothing about the token: a feed that is running is answered. Woken if
 * nobody pushes it, and only on the same fresh facts a new feed needs.
 */
async function existing(d: Deps, rec: LogFeed, publishSlot: bigint, now: number, ip: string): Promise<RegisterResult> {
  const e = rec.event, cfg = d.cfg ?? RULES.devnet, clock = d.now ?? Date.now;
  const v = await collectFacts([e.m], d.fetch).then(([f]) => (f!.unchecked ? null : judge(f!, { ...cfg, minLiquidityUsd: cfg.minLiquidityUsd / 2 }, now))).catch(() => null);
  if (v?.status === "refused") return { status: "refused", reasons: v.reasons };
  // cap from today's liquidity; if that cannot be read, from the floor of the recorded tier
  const oiCapUsd = v ? v.oiCapUsd : Math.floor(Math.min((e.t === "standard" ? cfg.standardLiquidityUsd : cfg.minLiquidityUsd) * cfg.oiFraction, cfg.oiMaxUsd));
  const ready: RegisterResult = { status: "ready", ...view(e), oiCapUsd };
  const slot = BigInt(await d.conn.getSlot("confirmed"));
  if (publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS) return ready;
  // creation counts as a wake, and at most one wake per feed per 5 min
  const recent = (at: number) => at - Math.max(lastWake.get(e.f) ?? 0, wokenOnChain(d.ids).get(e.f) ?? 0, rec.createdAt * 1000) < WAKE_EVERY_MS;
  if (recent(now)) return ready;
  if (!v) return unavailable("This token cannot be checked right now, so its price feed was not woken. Try again shortly.");
  if (!feedLogComplete(d.ids)) return unavailable(LOADING);
  const early = limited(cfg, ip, d.ids, () => 0, now);
  if (early) return early;
  await resolveWakes(d.conn, d.ids, d.admin.publicKey, now);
  const at = clock();
  await catchUp(d, at);
  if (recent(at)) return ready; // another instance woke it
  const no = limited(cfg, ip, d.ids, await awakeFeeds(d.conn, cfg, d.ids, at), at); // a wake costs the same as a new feed, or old mints would be a way around the limits
  if (no) return no;
  const done = start(at, ip);
  let outcome: Outcome = {};
  lastWake.set(e.f, at);
  try {
    const signature = await d.send(d.conn, wakeFeedTx(d.ids.program, d.ids.set, d.admin.publicKey, new PublicKey(e.f)), [d.admin]);
    outcome = { sent: true, signature };
    return { status: "woken", ...view(e), oiCapUsd, signature };
  } catch (err) {
    lastWake.delete(e.f);
    outcome = failure(err);
    return unavailable("The price feed could not be woken. Try again shortly.");
  } finally {
    done(outcome, clock());
  }
}
