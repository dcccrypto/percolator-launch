/** Where a launch stands, read from the chain. Nothing the page remembers decides what is sent next: a record, a relay account and a risk controller each exist or do not. */
import { Keypair, PublicKey } from "@solana/web3.js";
import { STATUS, companions, discoverReceipts, listAccounts, noOlderThan, parseInsPool, parseMarket, parseModuleInsReceipt } from "@percolator/lean";
import nacl from "tweetnacl";
import { readAgain, type AddonFlowDeps, type AddonsContext } from "../context";
import { scanAccounts } from "../../scan";
import { within } from "../../within";
import { RECORD_MAGIC, isOurs, ourCfgs } from "../launcher/reads";
import { isEmptyLock, lockedIn, readLock, stakeLockOf } from "../launcher/lock";
import { marketCostsMore } from "../launcher/token-costs";
import type { TokenChoices } from "./terms";

const { launcher: L, feedRelay: F } = companions;
/** nothing | its accounts are there and empty | the market exists without a price | it has a price and its buffer, and is not open | it ended before it opened */
export type TokenLaunchStage = "none" | "made" | "market" | "priced" | "closed";
export interface TokenLaunchState { stage: TokenLaunchStage; market?: PublicKey; /** the launcher config its record names (from "market" on) */ cfg?: PublicKey; maxOi?: bigint; /** the feed its relay reads (from "priced" on) */ feed?: PublicKey; relay?: PublicKey; /** the creator's loss buffer went in */ buffered?: boolean; /** ... and was taken out again since: none of their USDC is in this launch */ taken?: boolean; /** ... and its withdrawal is asked for */ leaving?: boolean; /** ... and is in the program's lock */ locked?: boolean; /** a lock was made for the stake, and nothing is in it */ lockReady?: boolean; /** made with terms this app does not show a market with: nobody would find it */ oldTerms?: boolean }

/** `receipt`: the account that the creator's loss buffer is written on, when its address is known: it is looked at itself. Without it the wallet's receipts are searched, which a node may answer some seconds late */
export async function readTokenLaunch(ctx: AddonsContext, creator: PublicKey, record: PublicKey, receipt?: PublicKey, /** the caller leaves ended ones out: what was in them is not searched for */ live = false): Promise<TokenLaunchState> {
  const l = ctx.dep.launcher!, prog = ctx.dep.feedRelay!, ri = await ctx.conn.getAccountInfo(record, "confirmed");
  if (!ri || !ri.owner.equals(l.program)) return { stage: "none" }; // lamports alone are no record
  if (ri.data.length && ri.data.every((b) => b === 0)) return { stage: "made" };
  const rec = L.parseMarketRecord(Buffer.from(ri.data));
  if (!rec.creator.equals(creator) || rec.oracleClass !== L.ORACLE_CLASS.feedRelay) throw new Error("This market was not started here by this wallet, so it cannot be finished here.");
  const at = ctx.dep.openingStake && stakeLockOf(ctx.dep.openingStake.program, rec.market, creator);
  const relay = rec.adapterCfg, [mi, ci, ...more] = await ctx.conn.getMultipleAccountsInfo([rec.market, relay, ...(receipt ? [receipt] : []), ...(at ? [at] : [])], "confirmed"), got = receipt ? more[0] : undefined;
  let m: ReturnType<typeof parseMarket> | null = null;
  try { m = mi ? parseMarket(Buffer.from(mi.data)) : null; } catch { m = null; }
  const priced = !!ci && ci.owner.equals(prog), ended = !m || m.status !== STATUS.ACTIVE;
  if (live && ended) return { stage: "closed", market: rec.market };
  const locked = !!m && !!at && lockedIn(readLock(ctx, at, more[more.length - 1]), { key: rec.market, marketId: m.marketId, bufferAuth: m.bufferAuth }, creator) > 0n, lockReady = !!at && isEmptyLock(ctx, more[more.length - 1]);
  // the price comes after the buffer, so a market with a price has it. Before that: a launch begun by an earlier version of this app puts it in together with the price
  const buffered = priced || (receipt ? !!got && got.owner.equals(ctx.lean.deployment.programs.insuranceModule) && got.data.some((b) => b !== 0) : locked || (await hasBuffer(ctx, creator, rec.market)));
  // its own receipt is there and empty, or gone although the price, which comes later, is there: the stake was withdrawn, as the page advises for a launch that is not to go on
  const taken = !!receipt && buffered && (got ? sharesOf(got.data) === 0n : priced);
  if (!m || ended) return { stage: "closed", market: rec.market, buffered: receipt && !taken ? buffered : await hasBuffer(ctx, creator, rec.market), ...(locked ? { locked } : {}) };
  const base = { market: rec.market, cfg: rec.cfg, maxOi: m.maxOi, relay, buffered, ...(locked ? { locked } : {}), ...(lockReady ? { lockReady } : {}), ...(taken ? { taken } : {}), ...(receipt && got && asksOut(got.data) ? { leaving: true } : {}), ...(marketCostsMore(m, null) ? { oldTerms: true } : {}) };
  return ci && priced ? { ...base, stage: "priced", feed: F.parseRelayCfg(Buffer.from(ci.data)).sourceAccount } : { ...base, stage: "market" };
}
export const LIST_MS = 15_000;
/**
 * The same chain, whose lists are asked for as of `slot` or later: the app's RPC proxy keeps some lists for 15 s (lean-gpa-programs.ts), and a question that names a slot has an answer of its own.
 * A node that has not reached the slot says so and is asked again (the SDK's listAccounts: 40 times, 250 ms apart), a busy one as for every read of a press (readAgain). A list is waited
 * for LIST_MS with all of that in it. Then the read fails, and no list of this look is asked any more
 */
export function listedSince(d: Pick<AddonFlowDeps, "onStatus" | "sleep" | "stopped"> & { ctx: AddonsContext }, slot: number | bigint): AddonsContext {
  const conn = d.ctx.conn; let over = false;
  const node = conn as unknown as { getProgramAccounts: (program: PublicKey, o?: object) => Promise<unknown> };
  const floored = Object.create(conn, { getProgramAccounts: { value: (program: PublicKey, o?: object) => (over ? Promise.reject(new Error("This look is over.")) : node.getProgramAccounts(program, o)) } }) as typeof conn;
  noOlderThan(floored, BigInt(slot) - 1n);
  const asks = { sleep: d.sleep, stopped: () => over || !!d.stopped?.(), onStatus: (s: string) => { if (!over) d.onStatus?.(s); } };
  const list = (program: PublicKey, o?: { filters?: Parameters<typeof listAccounts>[2] }) => within(readAgain(asks, () => listAccounts(floored, program, o?.filters ?? [])), LIST_MS).catch((e: unknown) => { over = true; throw e; });
  return { ...d.ctx, conn: Object.create(conn, { getProgramAccounts: { value: list } }) as typeof conn };
}
/**
 * The token launches of this wallet that the chain shows with its money in them and no price, or a price and no market opened (the caller looks at the risk controller). Read from the launcher's
 * records, so another browser and another tab count. Before the price nothing on chain says which token a market is for: `feed` is missing then. A read that fails throws: it is not "none"
 */
export async function stoppedOnChain(ctx: AddonsContext, creator: PublicKey): Promise<(TokenLaunchState & { record: PublicKey })[]> {
  const l = ctx.dep.launcher!, out: (TokenLaunchState & { record: PublicKey })[] = [], cfgs = await ourCfgs(ctx);
  const mine = (await scanAccounts(ctx.conn, l.program, [{ dataSize: L.MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }])).filter((row) => {
    let rec: ReturnType<typeof L.parseMarketRecord>;
    try { rec = L.parseMarketRecord(row.account.data as Buffer); } catch { return false; }
    return rec.creator.equals(creator) && rec.oracleClass === L.ORACLE_CLASS.feedRelay && isOurs(cfgs, rec);
  });
  for (let i = 0; i < mine.length; i += READ_AT_ONCE) {
    const some = mine.slice(i, i + READ_AT_ONCE), states = await Promise.all(some.map((row) => readTokenLaunch(ctx, creator, row.pubkey, undefined, true)));
    states.forEach((st, j) => { if ((st.stage === "market" || st.stage === "priced") && st.buffered && !st.oldTerms) out.push({ ...st, record: some[j]!.pubkey }); });
  }
  return out;
}
/** records of one wallet read side by side: a few, because the app's read address counts the requests of one caller */
const READ_AT_ONCE = 4;
/** null = not a receipt that can be read: that says nothing */
const sharesOf = (d: Uint8Array): bigint | null => { try { return parseModuleInsReceipt(Buffer.from(d)).shares; } catch { return null; } };
const asksOut = (d: Uint8Array): boolean => { try { return parseModuleInsReceipt(Buffer.from(d)).pendingWithdrawShares > 0n; } catch { return false; } };
/** has this wallet a part of the market's loss buffer, its own or in its lock? */
export async function hasBuffer(ctx: AddonsContext, owner: PublicKey, market: PublicKey): Promise<boolean> {
  const lock = ctx.dep.openingStake && stakeLockOf(ctx.dep.openingStake.program, market, owner), held = lock && readLock(ctx, lock, await ctx.conn.getAccountInfo(lock, "confirmed"));
  if (held && (sharesOf((await ctx.conn.getAccountInfo(held.receipt, "confirmed"))?.data ?? new Uint8Array()) ?? 0n) > 0n) return true;
  const rows = (await discoverReceipts(ctx.conn, ctx.lean.deployment.programs.insuranceModule, { owner })).filter((r) => r.data.shares > 0n);
  for (let i = 0; i < rows.length; i += 100) {
    const pools = await ctx.conn.getMultipleAccountsInfo(rows.slice(i, i + 100).map((r) => r.data.pool), "confirmed");
    if (pools.some((p) => { try { return !!p && parseInsPool(Buffer.from(p.data)).market.equals(market); } catch { return false; } })) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ launches in flight, so that a reload can finish them
 * `relay` is the key of the market's empty price account. It has one use, signing the price step; after that the account belongs to the program and the key opens nothing.
 * The keys of the three accounts that are made first come from it (launchKeys): each signs once for its empty account and once for what is written into it, and opens nothing after that.
 * It holds no money and no right before it either: the program accepts only the fixed terms of a user market (982, 983). It is forgotten as soon as the market has its price. */
export interface PendingLaunch { record: string; market: string; mint: string; symbol: string; relay: number[]; at: number; /** the last block that can still include the first transaction, moved on while its approval is open (flow.ts whileOpen); null = not known yet */ until: number | null; /** what the creator chose, atoms as text: finishing it later must not use other numbers */ chose?: { spreadBps: string; lpAmount: string; bufAmount: string; maxLevX100?: string; feesTo?: string }; /** a press of this launch was made under the words that the program holds its insurance stake */ saidLocked?: true }
export interface PendingStore { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void }
const keyOf = (cfg: PublicKey, wallet: PublicKey) => `percolator:token-launch:v1:${cfg.toBase58()}:${wallet.toBase58()}`;
const isPending = (x: unknown): x is PendingLaunch => { const p = x as PendingLaunch; return !!p && [p.record, p.market, p.mint].every((k) => { try { return new PublicKey(k).toBase58() === k; } catch { return false; } }) && typeof p.at === "number" && Array.isArray(p.relay) && p.relay.length === 32; };
/** the creator's own choices of a launch that stopped; null for one that was written down without them */
export function choicesOf(p: Pick<PendingLaunch, "chose">): TokenChoices | null {
  try { return p.chose ? { spreadBps: BigInt(p.chose.spreadBps), lpAmount: BigInt(p.chose.lpAmount), bufAmount: BigInt(p.chose.bufAmount), ...(p.chose.maxLevX100 ? { maxLevX100: BigInt(p.chose.maxLevX100) } : {}) } : null; } catch { return null; }
}
export const relaySeedOf = (k: Keypair): number[] => [...k.secretKey.subarray(0, 32)];
export const relayOf = (p: PendingLaunch): Keypair => Keypair.fromSeed(Uint8Array.from(p.relay));
/** the accounts of a launch that are made empty, before anything is in them. While they are, only who has these keys can use them: LaunchMarket and a first deposit want their signatures */
export interface LaunchKeys { record: Keypair; market: Keypair; receipt: Keypair }
export function launchKeys(relay: Keypair): LaunchKeys {
  const seed = relay.secretKey.subarray(0, 32), of = (what: string) => Keypair.fromSeed(nacl.hash(Uint8Array.from([...seed, ...new TextEncoder().encode(`percolator launch ${what}`)])).subarray(0, 32));
  return { record: of("record"), market: of("market"), receipt: of("receipt") };
}
/** null: written down by an earlier version of this app, whose market had keys of its own and got its buffer with its price */
export function keysOf(p: PendingLaunch): LaunchKeys | null { const k = launchKeys(relayOf(p)); return k.record.publicKey.toBase58() === p.record && k.market.publicKey.toBase58() === p.market ? k : null; }
/** Where notes are kept: the launcher config of the day they were written. With a new config the older ones are read too, or a launch that stopped under one of them could not be finished: its key is only here */
export type Books = PublicKey | readonly PublicKey[];
const each = (cfg: Books): readonly PublicKey[] => (Array.isArray(cfg) ? cfg as readonly PublicKey[] : [cfg as PublicKey]);
export function pendingLaunches(store: PendingStore, cfg: Books, wallet: PublicKey): PendingLaunch[] {
  return each(cfg).flatMap((c) => { try { const v = JSON.parse(store.get(keyOf(c, wallet)) ?? "[]") as unknown; return Array.isArray(v) ? v.filter(isPending) : []; } catch { return []; } });
}
/** a note that is there already stays where it is; a new one goes under the first config */
export function keepPending(store: PendingStore, cfg: Books, wallet: PublicKey, p: PendingLaunch): void {
  const all = each(cfg), at = all.find((c) => pendingLaunches(store, c, wallet).some((x) => x.record === p.record)) ?? all[0]!;
  store.set(keyOf(at, wallet), JSON.stringify([p, ...pendingLaunches(store, at, wallet).filter((x) => x.record !== p.record)].slice(0, 10)));
}
export function dropPending(store: PendingStore, cfg: Books, wallet: PublicKey, record: string): void {
  for (const c of each(cfg)) {
    const all = pendingLaunches(store, c, wallet), rest = all.filter((x) => x.record !== record);
    if (rest.length) { if (rest.length < all.length) store.set(keyOf(c, wallet), JSON.stringify(rest)); } else store.remove(keyOf(c, wallet));
  }
}

/**
 * Two tabs of one browser that wait for the same price see it in the same moment. The one that says here first that it makes the market goes on, the other stops. It is held from the last look at
 * the chain until the launch is written down (keepPending) and answered; a page that is gone lets it go by getting old. Where the browser has locks of its own they decide alone, without a gap: they
 * end with their page, so whoever reloads goes on at once.
 */
export const CLAIM_MS = 45_000, CLAIM_SETTLE_MS = 150;
/** is a note of `at` younger than `ms`? One from the future is old: the computer's clock was set back since, and waiting for it could take hours */
export const isFresh = (at: number, now: number, ms: number): boolean => now - at < ms && at - now < 1_000;
type Locks = { request: (name: string, o: { ifAvailable: true }, f: (lock: unknown) => Promise<void>) => Promise<unknown> };
/** call it to let go. `still`: is the launch still this tab's? Asked right before a market goes to the wallet, and asking renews the claim */
export type Claim = (() => void) & { still: () => boolean };
/** null = another tab is at it */
export async function claimLaunch(store: PendingStore, wallet: PublicKey, mint: string, now: () => number, sleep: (ms: number) => Promise<void>, locks: Locks | null = (typeof navigator === "undefined" ? undefined : (navigator as unknown as { locks?: Locks }).locks) ?? null): Promise<Claim | null> {
  const k = `percolator:launching:v1:${wallet.toBase58()}:${mint}`, me = `${Math.random().toString(36).slice(2)}`;
  const theirs = (): boolean => { const [who, at] = (store.get(k) ?? "").split(":"); return !lock && !!who && who !== me && isFresh(Number(at), now(), CLAIM_MS); };
  let free = () => {}, lock = false;
  if (locks) {
    // locks that do not work here, also those that throw at once, decide nothing: this is called with the price feed's rent paid
    const got = await (async () => new Promise<boolean>((ok, no) => { locks.request(k, { ifAvailable: true }, (l) => { if (!l) { ok(false); return Promise.resolve(); } lock = true; return new Promise<void>((done) => { free = done; ok(true); }); }).catch(no); }))().catch(() => true);
    if (!got) return null;
  }
  if (theirs()) { free(); return null; }
  store.set(k, `${me}:${now()}`);
  const kept = store.get(k) !== null, mine = (): boolean => !!store.get(k)?.startsWith(`${me}:`); // a store that keeps nothing says nothing of another tab
  if (!lock) await sleep(CLAIM_SETTLE_MS); // two that wrote at once: the later word stands. With the browser's lock held there is no second one
  if (theirs()) { free(); return null; }
  // by its note alone a claim gets old after CLAIM_MS, and what comes before the wallet can take longer: another tab may then have taken it, and may have let it go again
  const still = (): boolean => { if (lock) return true; if (kept && !mine()) return false; store.set(k, `${me}:${now()}`); return true; };
  return Object.assign(() => { if (mine()) store.remove(k); free(); }, { still });
}

/** the rent of a token's price feed is on its way (or waits for the wallet): until this block it is not paid a second time */
const rentKey = (feed: PublicKey) => `percolator:feed-rent:v1:${feed.toBase58()}`;
export const rentUntil = (store: PendingStore, feed: PublicKey): number | null => { const v = Number(store.get(rentKey(feed)) ?? NaN); return Number.isFinite(v) ? v : null; };
/** A wallet window is open for the rent, as of this moment (ms): the page that opened it says so again and again, so when it is reloaded or closed the word gets old by itself. Nothing is signed yet */
const ASKING = "asking:";
export const askingRent = (store: PendingStore, feed: PublicKey): number | null => { const v = store.get(rentKey(feed)); return v?.startsWith(ASKING) ? Number(v.slice(ASKING.length)) || 0 : null; };
export const keepAsking = (store: PendingStore, feed: PublicKey, now: number): void => store.set(rentKey(feed), `${ASKING}${now}`);
export const keepRent = (store: PendingStore, feed: PublicKey, until: number): void => store.set(rentKey(feed), String(until));
export const dropRent = (store: PendingStore, feed: PublicKey): void => store.remove(rentKey(feed));
