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

/** creation times (per instance; the log covers other instances and restarts for the global and total limits) */
const made: { at: number; ip: string }[] = [];
const lastWake = new Map<string, number>();
const inflight = new Map<string, Promise<RegisterResult>>();
let pending = 0;
export function resetRegistrar(): void { made.length = 0; lastWake.clear(); inflight.clear(); pending = 0; }

/** null = a creation is allowed now. Reads only; `made` is charged by the caller once everything else passed. */
function limited(cfg: RuleConfig, ip: string, feeds: LogFeed[], now: number): RegisterResult | null {
  while (made.length && now - made[0]!.at >= HOUR) made.shift();
  const after = (oldest: number) => Math.max(1, Math.ceil((oldest + HOUR - now) / 1000));
  const mine = made.filter((m) => m.ip === ip);
  if (mine.length >= cfg.perIpPerHour) return { status: "limited", error: `You can create ${cfg.perIpPerHour} price feeds an hour. Try again later.`, retryAfterSec: after(mine[0]!.at) };
  const onChain = feeds.map((f) => f.createdAt * 1000).filter((t) => now - t < HOUR);
  if (Math.max(made.length, onChain.length) >= cfg.globalPerHour) return { status: "limited", error: "Many price feeds are being created right now. Try again later.", retryAfterSec: after(Math.min(...onChain, ...made.map((m) => m.at))) };
  if (feeds.length + pending >= cfg.maxFeeds) return unavailable(`All ${cfg.maxFeeds} price feed slots are taken.`);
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
    return existing(d, rec, feed.publishSlot, now);
  }

  const [facts] = await collectFacts([mint], d.fetch);
  const v = judge(facts!, cfg, now);
  if (v.status !== "ok") return { status: "refused", reasons: v.reasons };
  const early = limited(cfg, ip, feeds, now);
  if (early) return early;

  const event: FeedEvent = {
    pf: 1, op: "feed", f: key.publicKey.toBase58(), m: mint, s: feedSymbol(facts!.symbol, mint), d: facts!.spl!.decimals, u: v.unitExp!,
    p: v.pools.map((p) => [p.dex, p.pool, p.quote]), t: v.tier!, g: v.flags,
  };
  const rentLamports = await conn.getMinimumBalanceForRentExemption(FEED_SIZE);
  const tx = createFeedTx({ program: ids.program, set: ids.set, admin: admin.publicKey, feed: key, event, rentLamports, prefunded: account?.lamports });
  // check again and charge in one synchronous step: other mints ran while we were reading
  const late = limited(cfg, ip, feeds, now);
  if (late) return late;
  const charge = { at: now, ip };
  made.push(charge);
  pending++;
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
    if ((e as Error)?.name === "ServerSignatureExecutionError") made.splice(made.indexOf(charge), 1);
    console.error(`[lean-feeds] feed creation failed: ${(e as Error)?.name ?? "error"}`);
    return unavailable("The price feed could not be created. Try again shortly.");
  } finally {
    pending--;
  }
}

/** an existing feed is answered whatever the token looks like now (a market may already use it); it is woken if nobody pushes it */
async function existing(d: Deps, rec: LogFeed, publishSlot: bigint, now: number): Promise<RegisterResult> {
  const e = rec.event, cfg = d.cfg ?? RULES.devnet;
  // cap from today's liquidity; if that cannot be read, from the floor of the recorded tier
  const oiCapUsd = await collectFacts([e.m], d.fetch).then(([f]) => judge(f!, cfg, now).oiCapUsd)
    .catch(() => Math.floor(Math.min((e.t === "standard" ? cfg.standardLiquidityUsd : cfg.minLiquidityUsd) * cfg.oiFraction, cfg.oiMaxUsd)));
  const ready: RegisterResult = { status: "ready", ...view(e), oiCapUsd };
  const slot = BigInt(await d.conn.getSlot("confirmed"));
  if (publishSlot !== 0n && slot - publishSlot <= STALE_SLOTS) return ready;
  // creation counts as a wake, and at most one wake per feed per 5 min
  if (now - Math.max(lastWake.get(e.f) ?? 0, rec.createdAt * 1000) < WAKE_EVERY_MS) return ready;
  lastWake.set(e.f, now);
  try {
    const signature = await d.send(d.conn, wakeFeedTx(d.ids.program, d.ids.set, d.admin.publicKey, new PublicKey(e.f)), [d.admin]);
    return { status: "woken", ...view(e), oiCapUsd, signature };
  } catch {
    lastWake.delete(e.f);
    return unavailable("The price feed could not be woken. Try again shortly.");
  }
}
