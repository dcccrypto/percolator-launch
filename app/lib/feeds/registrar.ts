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
import { readFeedLog, rememberFeed, type Ids, type LogFeed } from "./feed-log";

export const ADMIN_ENV = "LEAN_FEED_ADMIN_KEYPAIR";
export const ADMIN_FILE_ENV = "LEAN_FEED_ADMIN_KEYPAIR_FILE";
export const PROGRAM_ENV = "LEAN_PUSHFEED_PROGRAM";
export const SET_ENV = "LEAN_PUSHFEED_SET";
/** a feed with no quorum for this long is not being pushed */
export const STALE_SLOTS = 150n;
export const WAKE_EVERY_MS = 5 * 60_000;
const HOUR = 3_600_000;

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

/** when feeds were created or woken (per instance; the log covers other instances and restarts for the global and total limits) */
const made: { at: number; ip: string }[] = [];
const lastWake = new Map<string, number>();
const inflight = new Map<string, Promise<RegisterResult>>();
/** feeds being started (created or woken) right now, and ever: a count of awake feeds read a moment ago plus the starts since then is never too low */
let pending = 0, starts = 0;
export function resetRegistrar(): void { made.length = 0; lastWake.clear(); inflight.clear(); pending = 0; starts = 0; }
/** charge one start; call the result when it is over (true = the chain rejected it, nothing was made: the slot is given back) */
function start(at: number, ip: string): (rejected: boolean) => void {
  const charge = { at, ip };
  made.push(charge); pending++; starts++;
  return (rejected) => { pending--; if (rejected) made.splice(made.indexOf(charge), 1); };
}

const full = (cfg: RuleConfig) => unavailable(`All ${cfg.maxFeeds} price feeds that can run at once are in use. Try again in an hour: feeds without a market stop on their own.`);
/** feeds that are being pushed now. A feed without a market goes to sleep, so unused ones never fill the capacity for good. Read only when the log alone could reach the limit. */
async function awakeFeeds(conn: Connection, cfg: RuleConfig, feeds: LogFeed[], now: number): Promise<() => number> {
  const base = pending - starts, upTo = (n: number) => () => n + base + starts;
  if (feeds.length + pending < cfg.maxFeeds) return upTo(feeds.length);
  const slot = BigInt(await conn.getSlot("confirmed"));
  let n = 0;
  for (let i = 0; i < feeds.length; i += 100) {
    const part = feeds.slice(i, i + 100), infos = await conn.getMultipleAccountsInfo(part.map((f) => new PublicKey(f.event.f)), "confirmed");
    part.forEach((f, j) => {
      const publishSlot = (infos[j] && parseFeed(infos[j]!.data)?.publishSlot) || 0n;
      // just created or just woken: the pushers have not posted yet, it counts
      if ((publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS) || now - Math.max(lastWake.get(f.event.f) ?? 0, f.createdAt * 1000) < WAKE_EVERY_MS) n++;
    });
  }
  return upTo(n);
}

/** null = a creation or a wake is allowed now. Reads only; `made` is charged by the caller once everything else passed. */
function limited(cfg: RuleConfig, ip: string, feeds: LogFeed[], awake: () => number, now: number): RegisterResult | null {
  while (made.length && now - made[0]!.at >= HOUR) made.shift();
  const after = (oldest: number) => Math.max(1, Math.ceil((oldest + HOUR - now) / 1000));
  const mine = made.filter((m) => m.ip === ip);
  if (mine.length >= cfg.perIpPerHour) return { status: "limited", error: `You can start ${cfg.perIpPerHour} price feeds an hour. Try again later.`, retryAfterSec: after(mine[0]!.at) };
  const onChain = feeds.map((f) => f.createdAt * 1000).filter((t) => now - t < HOUR);
  if (Math.max(made.length, onChain.length) >= cfg.globalPerHour) return { status: "limited", error: "Many price feeds are being created right now. Try again later.", retryAfterSec: after(Math.min(...onChain, ...made.map((m) => m.at))) };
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
    if (!rec || !feed) return unavailable("This token's price feed was just created. Try again in a few seconds.");
    return existing(d, rec, feed.publishSlot, now, ip);
  }

  const [facts] = await collectFacts([mint], d.fetch);
  const v = judge(facts!, cfg, now);
  if (v.status !== "ok") return { status: "refused", reasons: v.reasons };
  const awake = await awakeFeeds(conn, cfg, feeds, now);
  const early = limited(cfg, ip, feeds, awake, now);
  if (early) return early;

  const event: FeedEvent = {
    pf: 1, op: "feed", f: key.publicKey.toBase58(), m: mint, s: feedSymbol(facts!.symbol, mint), d: facts!.spl!.decimals, u: v.unitExp!,
    p: v.pools.map((p) => [p.dex, p.pool, p.quote]), t: v.tier!, g: v.flags,
  };
  const rentLamports = await conn.getMinimumBalanceForRentExemption(FEED_SIZE);
  const tx = createFeedTx({ program: ids.program, set: ids.set, admin: admin.publicKey, feed: key, event, rentLamports, prefunded: account?.lamports });
  // check again and charge in one synchronous step: other mints ran while we were reading
  const late = limited(cfg, ip, feeds, awake, now);
  if (late) return late;
  const done = start(now, ip);
  let rejected = false;
  try {
    const signature = await d.send(conn, tx, [admin, key]);
    rememberFeed(ids, event, Math.floor(now / 1000));
    lastWake.set(event.f, now); // a new feed is awake
    return { status: "created", ...view(event), oiCapUsd: v.oiCapUsd, signature };
  } catch (e) {
    // the send may have landed anyway, or another instance won the race
    const after = await conn.getAccountInfo(key.publicKey, "confirmed").catch(() => undefined);
    if (after?.owner.equals(ids.program)) {
      const rec = (await readFeedLog(conn, ids, 0, now)).find((f) => f.event.f === event.f);
      if (rec) return { status: "ready", ...view(rec.event), oiCapUsd: v.oiCapUsd };
      return unavailable("This token's price feed was just created. Try again in a few seconds.");
    }
    // a transaction the chain rejected made nothing: give the slot back. An unknown outcome keeps it.
    rejected = (e as Error)?.name === "ServerSignatureExecutionError";
    console.error(`[lean-feeds] feed creation failed: ${(e as Error)?.name ?? "error"}`);
    return unavailable("The price feed could not be created. Try again shortly.");
  } finally {
    done(rejected);
  }
}

/**
 * An existing feed: checked again before another market is built on it, with half the liquidity floor (a token near the floor must not flip between yes and no). A token
 * that collapsed since is refused; markets already on the feed keep it. A lookup that fails says nothing about the token: the feed is answered. Woken if nobody pushes it.
 */
async function existing(d: Deps, rec: LogFeed, publishSlot: bigint, now: number, ip: string): Promise<RegisterResult> {
  const e = rec.event, cfg = d.cfg ?? RULES.devnet;
  const v = await collectFacts([e.m], d.fetch).then(([f]) => (f!.unchecked ? null : judge(f!, { ...cfg, minLiquidityUsd: cfg.minLiquidityUsd / 2 }, now))).catch(() => null);
  if (v?.status === "refused") return { status: "refused", reasons: v.reasons };
  // cap from today's liquidity; if that cannot be read, from the floor of the recorded tier
  const oiCapUsd = v ? v.oiCapUsd : Math.floor(Math.min((e.t === "standard" ? cfg.standardLiquidityUsd : cfg.minLiquidityUsd) * cfg.oiFraction, cfg.oiMaxUsd));
  const ready: RegisterResult = { status: "ready", ...view(e), oiCapUsd };
  const slot = BigInt(await d.conn.getSlot("confirmed"));
  if (publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS) return ready;
  // creation counts as a wake, and at most one wake per feed per 5 min
  if (now - Math.max(lastWake.get(e.f) ?? 0, rec.createdAt * 1000) < WAKE_EVERY_MS) return ready;
  const feeds = await readFeedLog(d.conn, d.ids, undefined, now);
  const no = limited(cfg, ip, feeds, await awakeFeeds(d.conn, cfg, feeds, now), now); // a wake costs the same as a new feed, or old mints would be a way around the limits
  if (no) return no;
  const done = start(now, ip);
  let rejected = false;
  lastWake.set(e.f, now);
  try {
    const signature = await d.send(d.conn, wakeFeedTx(d.ids.program, d.ids.set, d.admin.publicKey, new PublicKey(e.f)), [d.admin]);
    return { status: "woken", ...view(e), oiCapUsd, signature };
  } catch (err) {
    lastWake.delete(e.f);
    rejected = (err as Error)?.name === "ServerSignatureExecutionError";
    return unavailable("The price feed could not be woken. Try again shortly.");
  } finally {
    done(rejected);
  }
}
