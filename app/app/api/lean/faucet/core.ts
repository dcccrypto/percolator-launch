/**
 * Devnet "Get test USDC" faucet logic (route.ts is the thin HTTP wrapper). OFF unless a faucet key is configured
 * (LEAN_FAUCET_KEYPAIR_FILE = path to a key file, else LEAN_FAUCET_KEYPAIR = the JSON byte array itself, for a hosted env var)
 * AND the connection's genesis hash is devnet's. Grants a fixed amount per wallet per 24 h (in-memory limiter: per server instance).
 * If the key is the quote mint's authority it MINTS; otherwise it TRANSFERS from its own token account (a dedicated faucet wallet
 * that is not the mint authority). The same transaction tops the recipient's SOL up to a target so a brand-new wallet can pay fees and rent.
 * The key is never logged or returned; a bad key logs a fixed string.
 */
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, createTransferCheckedInstruction, getAccount, getAssociatedTokenAddress, getMint, TokenAccountNotFoundError, TokenInvalidAccountOwnerError, TokenInvalidAccountSizeError } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { ServerSignatureExecutionError, ServerTxNotSentError } from "@/lib/server-rpc";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { allocateOnce, isAllocated, seedAddress, TICKET_SIZE } from "@/lib/feeds/pushfeed";
import { LEAN_GENESIS, isDevnetCluster, leanCluster, normalizeLeanCluster } from "@/lib/engine/cluster";
import { leanDeploymentInline } from "@/lib/engine/config";
import { normalizeAddress } from "@/lib/chart/ws-guards";
import { balanceAt, rentFor } from "@/lib/rent-read";

export const FAUCET_ENV = "LEAN_FAUCET_KEYPAIR_FILE";
export const FAUCET_DEFAULT_UNITS = 1_000n;
/** whole test-USDC units per grant: env LEAN_FAUCET_USDC_UNITS (1..10000, default 1000). A creator needs 1010 to enable trading with the
 *  form's default liquidity (1000 + 5 per settlement account), so a devnet deployment that wants creators to launch on faucet funds sets ~2500. */
export function faucetUnits(env: NodeJS.ProcessEnv = process.env): bigint {
  const raw = env.LEAN_FAUCET_USDC_UNITS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return FAUCET_DEFAULT_UNITS;
  const n = BigInt(raw);
  return n < 1n ? FAUCET_DEFAULT_UNITS : n > 10_000n ? 10_000n : n;
}

export const FAUCET_WINDOW_MS = 24 * 60 * 60 * 1000;

export const FAUCET_KEY_ENV = "LEAN_FAUCET_KEYPAIR";
export const SOL_TARGET_ENV = "LEAN_FAUCET_SOL_TARGET_LAMPORTS";
export const DEFAULT_SOL_TARGET_LAMPORTS = 250_000_000n;
export const MAX_SOL_TARGET_LAMPORTS = 1_000_000_000n;
/** the faucet key keeps at least this much SOL after sending SOL; below it that part is skipped. The USDC is still granted: its fee, a new token account and the three tickets go under the floor */
export const FAUCET_SOL_FLOOR_LAMPORTS = 50_000_000n;
/** margin for the signature fee and a new recipient token account (rent-exempt 165 bytes), both paid by the faucet key */
const TX_COST_MARGIN_LAMPORTS = 5_000n + 2_039_280n;

function parseKey(raw: string): Keypair {
  const bytes = Uint8Array.from(JSON.parse(raw) as number[]);
  if (bytes.length !== 64) throw new Error("length");
  return Keypair.fromSecretKey(bytes);
}

export function readFaucetKey(env: NodeJS.ProcessEnv = process.env, read: (p: string) => string = (p) => readFileSync(p, "utf8")): Keypair | null {
  const file = env[FAUCET_ENV]?.trim();
  if (file) {
    try { return parseKey(read(file)); } catch {
      console.error("[lean-faucet] the faucet key file could not be read; the faucet is off");
      return null;
    }
  }
  const inline = env[FAUCET_KEY_ENV]?.trim();
  if (!inline) return null;
  try { return parseKey(inline); } catch {
    console.error("[lean-faucet] the faucet key env var could not be parsed; the faucet is off");
    return null;
  }
}

/** recipient SOL target in lamports: default 0.25 SOL, capped at 1 SOL, 0 (or a negative / unparsable-to-0 value) disables; garbage falls back to the default */
export function solTargetLamports(env: NodeJS.ProcessEnv = process.env): bigint {
  const raw = env[SOL_TARGET_ENV]?.trim();
  if (!raw) return DEFAULT_SOL_TARGET_LAMPORTS;
  if (!/^-?\d+$/.test(raw)) return DEFAULT_SOL_TARGET_LAMPORTS;
  const v = BigInt(raw);
  if (v <= 0n) return 0n;
  return v > MAX_SOL_TARGET_LAMPORTS ? MAX_SOL_TARGET_LAMPORTS : v;
}

/** lamports to send: the shortfall to `target`, or 0 when the recipient is at/above it or the faucet key would fall under the floor (after fee and a possible new token account) */
export function solTopUp(recipientLamports: bigint, faucetLamports: bigint, target: bigint): { lamports: bigint; skipped: boolean } {
  if (target <= 0n || recipientLamports >= target) return { lamports: 0n, skipped: false };
  const need = target - recipientLamports;
  if (faucetLamports - need - TX_COST_MARGIN_LAMPORTS < FAUCET_SOL_FLOOR_LAMPORTS) return { lamports: 0n, skipped: true };
  return { lamports: need, skipped: false };
}

/**
 * The faucet belongs to a DEVNET deployment only, whatever else is configured: the build's cluster (NEXT_PUBLIC_LEAN_CLUSTER / _DEFAULT_NETWORK) must be devnet,
 * and an inlined manifest (NEXT_PUBLIC_LEAN_DEPLOYMENT) must not name another cluster or genesis hash. A mainnet manifest therefore never enables it, even with a key file and a devnet RPC.
 * (A manifest served from NEXT_PUBLIC_LEAN_DEPLOYMENT_URL is not fetched here; the app refuses it on a devnet build in lib/engine/cluster.ts, and the RPC genesis check below stays.)
 */
export function clusterAllowsFaucet(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    if (!isDevnetCluster(leanCluster({ lean: env.NEXT_PUBLIC_LEAN_CLUSTER, net: env.NEXT_PUBLIC_DEFAULT_NETWORK }))) return false;
    const inline = env.NEXT_PUBLIC_LEAN_DEPLOYMENT?.trim();
    if (inline) {
      const m = JSON.parse(inline) as Record<string, unknown>;
      const named = m.network ?? m.cluster;
      if (named !== undefined && named !== null && normalizeLeanCluster(named) !== "devnet") return false;
      if (m.genesisHash !== undefined && m.genesisHash !== null && m.genesisHash !== LEAN_GENESIS.devnet) return false;
    }
    return true;
  } catch { return false; }
}

/** "unknown" = the chain did not answer: not the same as another chain */
export type ClusterSeen = "devnet" | "other" | "unknown";
export async function clusterSeen(conn: Connection): Promise<ClusterSeen> {
  try { return (await conn.getGenesisHash()) === DEVNET_GENESIS_HASH ? "devnet" : "other"; } catch { return "unknown"; }
}
export async function isDevnet(conn: Connection): Promise<boolean> {
  return (await clusterSeen(conn)) === "devnet";
}

/** what an endpoint's chain was seen to be. A chain does not change its hash, so every page that asks shares one question */
const seenBy = new Map<string, Promise<ClusterSeen>>();
export const NO_NETWORK = "The network did not answer. Try again shortly.";
export function clusterSeenOnce(conn: Connection): Promise<ClusterSeen> {
  const url = (conn as { rpcEndpoint?: unknown }).rpcEndpoint;
  if (typeof url !== "string") return clusterSeen(conn);
  let p = seenBy.get(url);
  if (!p) {
    seenBy.set(url, (p = clusterSeen(conn)));
    void p.then((v) => { if (v === "unknown") seenBy.delete(url); });
  }
  return p;
}

/**
 * Is the button shown. A chain that does not answer is not "off": the page asks once, and a claim looks at the chain again before anything is signed.
 */
export async function faucetEnabled(conn: Connection, key: Keypair | null): Promise<boolean> {
  return key !== null && clusterAllowsFaucet() && !!faucetMint() && /* no token to give: every claim would be refused */ (await clusterSeenOnce(conn)) !== "other";
}

/** the wallet's claim of a UTC day, as its ticket has it (below): both let it ask again at 00:00 UTC */
const last = new Map<string, number>(), unsure = new Map<string, number>();
/** wallets whose claim is being made now */
const open = new Set<string>();
export function resetFaucetLimiter(): void { using.clear(); last.clear(); unsure.clear(); open.clear(); held = 0n; gone = 0n; }
const dayOf = (ms: number): number => Math.floor(ms / FAUCET_WINDOW_MS);
/** reserve the wallet's slot; false when it already claimed this day, or a send of its is still unsure */
export function reserve(wallet: string, now = Date.now()): boolean {
  const t = last.get(wallet);
  if ((t !== undefined && dayOf(t) === dayOf(now)) || now < (unsure.get(wallet) ?? 0)) return false;
  last.set(wallet, now);
  return true;
}
export function release(wallet: string): void { last.delete(wallet); unsure.delete(wallet); }
/** a failed or unconfirmed send may still have landed: keep the wallet from claiming again for `ms` instead of freeing the slot (no double mint on a confirm timeout) */
/** a blockhash is valid for ~150 slots (about 60-90 s); after this a built transaction can no longer land, so a retry cannot double-grant */
export const UNCONFIRMED_HOLD_MS = 600_000;
export function hold(wallet: string, ms: number, now = Date.now()): void { last.delete(wallet); unsure.set(wallet, now + ms); }

/** all wallets together: at most `max` mints per hour (a loop over fresh wallets must not drain the authority's SOL; default 60, env LEAN_FAUCET_MAX_PER_HOUR; the history and the tickets below hold the same number across instances) */
const recent: number[] = [];
export function resetGlobalCap(): void { recent.length = 0; }
export function globalCapOk(now = Date.now(), max = maxPerHour()): boolean {
  while (recent.length && now - recent[0]! >= 3_600_000) recent.shift();
  if (recent.length >= (Number.isFinite(max) && max > 0 ? max : 20)) return false;
  recent.push(now); return true;
}


/**
 * Limits that survive across serverless instances without a database. The in-memory limiters above are per instance, and a hosted deployment runs several, so
 * on their own they let a loop of fresh wallets (or one wallet) through and make the hourly cap far too low for a launch day (measured 23 Dec: 30 fresh wallets from
 * one address, 26 served, a second claim of the first wallet answered "busy"). The faucet's own transaction history is shared state every instance can read:
 *  - every grant carries a Memo naming the caller by a salted hash (never the address itself); getSignaturesForAddress returns that memo with each signature,
 *    so one read gives the last hour's grants (global cap) and the last 24 h of grants per caller (per-address cap);
 *  - a wallet that already holds half a grant or more of the token is not granted again (its own balance, read from chain).
 * A history that cannot be read lets the claim through: the tickets below still count it. Tickets that cannot be read refuse it: nothing else is shared by all servers.
 */
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const MEMO_SKEW_MINUTES = 10;
export const IP_WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 3_600_000;
export const DEFAULT_MAX_PER_HOUR = 60;
export const DEFAULT_MAX_PER_IP_DAY = 5;
const posInt = (raw: string | undefined, d: number): number => { const n = Number(raw); return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : d; };
export const maxPerHour = (env: NodeJS.ProcessEnv = process.env): number => posInt(env.LEAN_FAUCET_MAX_PER_HOUR, DEFAULT_MAX_PER_HOUR);
/** addresses that are not held to the per-address cap (our own test machines): env LEAN_FAUCET_IP_ALLOW, comma separated; the hourly cap still applies to them */
export function ipAllowed(ip: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!ip) return false;
  const raw = env.LEAN_FAUCET_IP_ALLOW?.trim(); if (!raw) return false;
  return raw.split(",").some((x) => x.trim() && normalizeAddress(x) === normalizeAddress(ip));
}
export const maxPerIpDay = (env: NodeJS.ProcessEnv = process.env): number => posInt(env.LEAN_FAUCET_MAX_PER_IP_24H, DEFAULT_MAX_PER_IP_DAY);

/** a short salted hash of the caller's address (salt = the faucet key, so the tag cannot be tested against a list of addresses) */
export function callerTag(ip: string, key: Keypair): string {
  return createHash("sha256").update(key.secretKey).update("|pf1|").update(ip).digest("base64url").slice(0, 11);
}
/**
 * The memo of a grant: "pf1:<tag or ->:<first 6 chars of the wallet>:<unix minute>:<mac>", the mac an HMAC under the faucet key. Anyone can put a memo on a transaction
 * that mentions the faucet account (it then shows up in the faucet's history), so the history is only believed where the mac checks out, and a copied memo counts once
 * (see durableVerdict). Without the key nobody can mint a new valid memo; copying one only repeats a grant that is already counted.
 */
const macOf = (key: Keypair, body: string): string => createHmac("sha256", key.secretKey).update(body).digest("base64url").slice(0, 8);
export function memoFor(tag: string | null, wallet: string, nowMs: number, key: Keypair): string {
  const body = `pf1:${tag ?? "-"}:${wallet.slice(0, 6)}:${Math.floor(nowMs / 60_000)}:${randomBytes(3).toString("base64url")}`;
  return `${body}:${macOf(key, body)}`;
}
export function memoIx(text: string): TransactionInstruction {
  return new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from(text, "utf8") });
}
const MEMO_RE = /(pf1:(?:[A-Za-z0-9_-]{11}|-):[1-9A-HJ-NP-Za-km-z]{6}:(\d+):[A-Za-z0-9_-]{4}):([A-Za-z0-9_-]{8})/;
/** the grant a memo (as getSignaturesForAddress reports it, "[43] pf1:...") records: its text and caller tag; null when it is not a grant memo of this key */
export function grantOfMemo(memo: string | null | undefined, key: Keypair): { text: string; tag: string | null; minute: number } | null {
  const m = MEMO_RE.exec(memo ?? ""); if (!m || macOf(key, m[1]!) !== m[3]) return null;
  const tag = m[1]!.split(":")[1]!;
  return { text: `${m[1]}:${m[3]}`, tag: tag === "-" ? null : tag, minute: Number(m[2]) };
}
export interface SigInfo { err: unknown; memo?: string | null; blockTime?: number | null }
export interface DurableVerdict { ok: boolean; status?: number; error?: string }
/**
 * The faucet's recent signatures, newest first: up to 3 pages of 1000, stopping once a page reaches back past the 24 h window; null when the read fails. Anybody can send the
 * faucet's address cheap transactions, so a walk that ends before it has seen the last hour counts nothing: "flooded". Then the tickets decide alone (claim): they are our own grants,
 * which nobody else can write. One that ends between an hour and a day back still counts what it saw.
 */
export async function readHistory(conn: Connection, key: Keypair, nowMs: number): Promise<SigInfo[] | "flooded" | null> {
  const all: SigInfo[] = []; let before: string | undefined;
  try {
    for (let page = 0; page < 3; page++) {
      const r = (await conn.getSignaturesForAddress(key.publicKey, before ? { limit: 1000, before } : { limit: 1000 }, "confirmed")) as (SigInfo & { signature?: string })[];
      all.push(...r);
      const last = r[r.length - 1];
      if (r.length < 1000 || !last?.signature || typeof last.blockTime !== "number" || nowMs - last.blockTime * 1000 > IP_WINDOW_MS) return all;
      before = last.signature;
    }
    const end = all[all.length - 1]!.blockTime!;
    return nowMs - end * 1000 > HOUR_MS ? all : "flooded";
  } catch { return null; }
}
/** pure: the verdict from the faucet's recent signatures (newest first) */
export function durableVerdict(sigs: SigInfo[], tag: string | null, nowMs: number, caps: { perHour: number; perCallerDay: number }, key: Keypair): DurableVerdict {
  let hour = 0; const mine: number[] = [], seen = new Set<string>();
  // oldest first: a memo copied onto a later transaction is ignored and the grant keeps the age of the transaction it really belongs to
  for (const s of [...sigs].sort((a, b) => (a.blockTime ?? Infinity) - (b.blockTime ?? Infinity))) {
    if (s.err) continue; // a failed transaction granted nothing
    if (typeof s.blockTime !== "number") continue; // not placed in a block yet or unknown: ignore
    const g = grantOfMemo(s.memo, key);
    // a memo copied from the public history onto a new transaction carries an old minute: it must match the block time of the transaction it is on
    if (!g || Math.abs(Math.floor(s.blockTime / 60) - g.minute) > MEMO_SKEW_MINUTES || seen.has(g.text)) continue; // not a grant of ours (top-ups, tests, a forged, replayed or copied memo)
    seen.add(g.text);
    const age = nowMs - s.blockTime * 1000;
    if (age < HOUR_MS) hour++;
    if (tag && age < IP_WINDOW_MS && g.tag === tag) mine.push(s.blockTime * 1000);
  }
  if (hour >= caps.perHour) return { ok: false, status: 429, error: "the faucet is busy; try again later" };
  if (tag && mine.length >= caps.perCallerDay) return { ok: false, status: 429, error: ipRefused(mine[mine.length - caps.perCallerDay]! + IP_WINDOW_MS, nowMs) };
  return { ok: true };
}

/**
 * Tickets. The history above shows only grants that have landed; two servers with grants on their way would each count without the other's. So every grant also allocates one byte
 * at up to three addresses made from the faucet key: one for the wallet and the day, one for the hour and a number below its limit, one for the caller, the day and a number below theirs. The System program allocates
 * an address once, so the chain itself refuses the grant over the limit, whichever server sent it. (Clock hours and days: the history holds the sliding ones.)
 */
const TICKET_TRIES = 6, MAX_LOOK = 90;
/** tickets this instance is using, and until when it remembers them: the chain may not show them yet */
const using = new Map<string, number>();
interface Slot { seeds: string[]; rentLamports: number }
const allocated = async (conn: Connection, key: Keypair, seeds: string[]): Promise<boolean[]> => (await conn.getMultipleAccountsInfo(seeds.map((s) => seedAddress(key.publicKey, s)), "confirmed")).map(isAllocated);
/** the tickets for one grant, held from here on; "wallet" = it was served today; "hour" or "caller" = none left; null = they could not be read */
async function takeSlot(conn: Connection, key: Keypair, wallet: string, tag: string | null, now: number): Promise<Slot | "wallet" | "hour" | "caller" | null> {
  const max = maxPerHour(), from = max > MAX_LOOK ? randomInt(max) : 0; // a very high limit: a part of its tickets is enough to find a free one
  const hour = Array.from({ length: Math.min(max, MAX_LOOK) }, (_, i) => `fh:${Math.floor(now / HOUR_MS)}:${(from + i) % max}`);
  const served = `fw:${callerTag(`wallet:${wallet}`, key)}:${Math.floor(now / FAUCET_WINDOW_MS)}`; // one for each wallet and day: its balance does not show a grant that is on its way
  const mine = tag ? Array.from({ length: Math.min(maxPerIpDay(), 100) }, (_, i) => `fc:${tag}:${Math.floor(now / IP_WINDOW_MS)}:${i}`) : [];
  try {
    const [[given, ...a], b, rentLamports] = await Promise.all([allocated(conn, key, [served, ...hour]), mine.length ? allocated(conn, key, mine) : [], rentFor(conn, TICKET_SIZE)]);
    // from here to the end in one step: no other claim can pick the same
    for (const [s, until] of using) if (until <= now) using.delete(s);
    if (given || using.has(served)) return "wallet";
    const freeHour = hour.filter((s, i) => !a[i] && !using.has(s)), own = mine.find((s, i) => !b[i] && !using.has(s));
    if (mine.length && !own) return "caller";
    if (!freeHour.length) return "hour";
    const seeds = [served, freeHour[randomInt(freeHour.length)]!, ...(own ? [own] : [])];
    for (const s of seeds) using.set(s, now + UNCONFIRMED_HOLD_MS);
    return { seeds, rentLamports };
  } catch { console.error("[lean-faucet] the tickets could not be read; nothing is given out"); return null; }
}

/** per instance, per caller (the history above only sees grants that already landed, so a burst from one address would all pass it) */
const ipHits = new Map<string, number[]>();
export function resetIpCap(): void { ipHits.clear(); }
export function ipCapOk(tag: string, now = Date.now(), max = maxPerIpDay()): boolean {
  const l = (ipHits.get(tag) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  if (l.length >= max) { ipHits.set(tag, l); return false; }
  l.push(now); ipHits.set(tag, l);
  if (ipHits.size > 5000) for (const [k, v] of ipHits) if (!v.some((t) => now - t < IP_WINDOW_MS)) ipHits.delete(k);
  return true;
}
/** when an address that `ipCapOk` refused has room again */
const ipOpensAt = (tag: string, now: number, max = maxPerIpDay()): number => { const l = ipHits.get(tag) ?? []; return (l[l.length - max] ?? now) + IP_WINDOW_MS; };
/** a claim that was counted in the hour and then not made */
function globalCapBack(at: number): void { const i = recent.lastIndexOf(at); if (i >= 0) recent.splice(i, 1); }

/**
 * SOL promised to claims that are on their way: their balances are read before any of them lands, so each one must leave room for the others. `gone` only grows:
 * what was released while a claim was reading the balance may not be in that reading yet.
 */
let held = 0n, gone = 0n;
function reserveSol(lamports: bigint): () => void {
  held += lamports;
  let open = true;
  return () => { if (open) { open = false; held -= lamports; gone += lamports; } };
}
/** a claim that was counted for its address and then not made */
function ipCapBack(tag: string, at: number): void { const l = ipHits.get(tag), i = l?.lastIndexOf(at) ?? -1; if (i >= 0) l!.splice(i, 1); }
const ALREADY = "Already claimed today. You can claim again after 00:00 UTC.";
/** refused while nobody knows whether this day's claim was given: one is being made, or its send is unsure */
const NOT_SETTLED = "An earlier claim of this wallet is not settled yet. Look at your balance in a minute. If nothing has come after 10 minutes, try again.";
const ipRefused = (opensAt: number, now: number, /** what counted the grants cannot tell a later time */ least = ""): string => { const h = Math.ceil((opensAt - now) / HOUR_MS); return `This network address has already received test funds several times in the last 24 hours. You can claim again ${h <= 1 ? "within an hour" : `in about ${h} h`}${least}, or use the funds you already have.`; };

/** a wallet that already holds this much of the token (half a grant) is not granted again: it has not used what it got */
export function alreadyHolds(balance: bigint, grant: bigint): boolean { return balance * 2n >= grant; }

/** same-origin only: a browser page of another site cannot make a visitor's browser call the faucet (Origin / Referer host must be this host) */
export function sameOrigin(origin: string | null, referer: string | null, host: string | null): boolean {
  const src = origin ?? referer; if (!src || !host) return false;
  try { return new URL(src).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}

const NO_ANSWER = "The faucet could not reach the network. Try again shortly.";
/** sent, and nobody knows yet whether it is in: "failed" would be a guess, and another claim is refused for as long as the hold lasts (UNCONFIRMED_HOLD_MS) */
export const FAUCET_UNCLEAR = "Your test money may already be on its way. Look at your balance in a minute. If nothing has come after 10 minutes, ask again.";
/** the chain answered and there is no such account; anything else is a read that failed */
const noSuchAccount = (e: unknown): boolean => e instanceof TokenAccountNotFoundError || e instanceof TokenInvalidAccountOwnerError || e instanceof TokenInvalidAccountSizeError;

export type FaucetResult =
  | { ok: true; signature: string; amount: string; usdc: string; solLamports: string; solNote?: string }
  | { ok: false; status: number; error: string };

/** the one token this faucet gives: LEAN_FAUCET_MINT, else the test USDC of the deployment that this app is built for */
export function faucetMint(): string | null {
  const set = process.env.LEAN_FAUCET_MINT?.trim(); if (set) return set;
  try { const m = JSON.parse(leanDeploymentInline() ?? "null") as { mint?: unknown; quoteMint?: unknown } | null, k = m?.mint ?? m?.quoteMint; return typeof k === "string" ? k : null; } catch { return null; }
}

export async function claim(
  conn: Connection, key: Keypair, walletStr: string, mintStr: string,
  send: (conn: Connection, tx: Transaction, key: Keypair) => Promise<string>, now = Date.now(),
  opts: { durable?: boolean; ip?: string | null } = {},
): Promise<FaucetResult> {
  let wallet: PublicKey, mint: PublicKey;
  try { wallet = new PublicKey(walletStr); mint = new PublicKey(mintStr); } catch { return { ok: false, status: 400, error: "bad wallet or mint address" }; }
  if (!clusterAllowsFaucet()) return { ok: false, status: 503, error: "faucet is off" };
  const chain = await clusterSeen(conn);
  if (chain !== "devnet") return { ok: false, status: 503, error: chain === "other" ? "faucet is off" : NO_ANSWER };
  // ONE token, whichever way it is given: the caller names it, and anybody can make a token whose minter is this faucet
  const only = faucetMint();
  if (!only) console.error("[lean-faucet] no token is configured (LEAN_FAUCET_MINT, or the mint in NEXT_PUBLIC_LEAN_DEPLOYMENT): nothing is given out");
  if (only !== mint.toBase58()) return { ok: false, status: 400, error: "this faucet does not serve that token" };
  let m: Awaited<ReturnType<typeof getMint>>;
  try { m = await getMint(conn, mint, "confirmed"); } catch (e) {
    return noSuchAccount(e) ? { ok: false, status: 400, error: "this faucet does not serve that token" } : { ok: false, status: 503, error: NO_ANSWER };
  }
  const minting = !!m.mintAuthority && m.mintAuthority.equals(key.publicKey);
  const w = wallet.toBase58();
  if (!reserve(w, now)) return { ok: false, status: 429, error: open.has(w) || now < (unsure.get(w) ?? 0) ? NOT_SETTLED : ALREADY };
  open.add(w);
  const amount = faucetUnits() * 10n ** BigInt(m.decimals);
  let built = false, giveBack = () => {}, freeSol = () => {}, signature = "", solLamports = 0n; let solNote: string | undefined;
  try {
    const faucetAta = await getAssociatedTokenAddress(mint, key.publicKey);
    if (!minting) {
      const have = await getAccount(conn, faucetAta, "confirmed").then((a) => a.amount, (e) => { if (noSuchAccount(e)) return 0n; throw e; });
      if (have < amount) { release(w); return { ok: false, status: 503, error: "The faucet is empty right now; try later" }; }
    }
    const ata = await getAssociatedTokenAddress(mint, wallet);
    const tag = opts.ip && !ipAllowed(opts.ip) ? callerTag(opts.ip, key) : null; // an allow-listed address is not tracked per address
    if (opts.durable) {
      const held = await getAccount(conn, ata, "confirmed").then((a) => a.amount).catch(() => 0n);
      if (alreadyHolds(held, amount)) {
        release(w);
        return { ok: false, status: 429, error: `This wallet already holds ${(held / 10n ** BigInt(m.decimals)).toLocaleString("en-US")} test USDC. You can claim again when it is below ${(amount / 2n / 10n ** BigInt(m.decimals)).toLocaleString("en-US")}; there is one claim a day for each wallet (UTC).` };
      }
      const sigs = await readHistory(conn, key, now);
      if (sigs === "flooded") console.error("[lean-faucet] others' transactions fill the history; the tickets decide alone");
      else if (sigs) {
        const v = durableVerdict(sigs, tag, now, { perHour: maxPerHour(), perCallerDay: maxPerIpDay() }, key);
        if (!v.ok) { release(w); return { ok: false, status: v.status!, error: v.error! }; }
      } else console.error("[lean-faucet] the claim history could not be read; the tickets decide alone");
    }
    // the caller's own limit first: one address that is over it must not use up everybody's hour
    if (tag && !ipCapOk(tag, now)) { release(w); return { ok: false, status: 429, error: ipRefused(ipOpensAt(tag, now), now) }; }
    if (!globalCapOk(now, maxPerHour())) { if (tag) ipCapBack(tag, now); release(w); return { ok: false, status: 429, error: "the faucet is busy; try again later" }; }
    giveBack = () => { globalCapBack(now); if (tag) ipCapBack(tag, now); };
    for (let tries = 1; ; tries++) {
      const slot = opts.durable ? await takeSlot(conn, key, w, tag, now) : null;
      // without the tickets nothing that all servers share would count this grant
      if (opts.durable && !slot) { release(w); giveBack(); return { ok: false, status: 503, error: NO_ANSWER }; }
      if (slot === "wallet" || slot === "hour" || slot === "caller") {
        release(w); giveBack();
        return { ok: false, status: 429, error: slot === "wallet" ? ALREADY : slot === "caller" ? ipRefused((dayOf(now) + 1) * FAUCET_WINDOW_MS, now, " at the earliest") : "the faucet is busy; try again later" };
      }
      const tx = new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(key.publicKey, ata, wallet, mint));
      if (opts.durable) tx.add(memoIx(memoFor(tag, w, now, key)));
      tx.add(minting
        ? createMintToInstruction(mint, ata, key.publicKey, amount)
        : createTransferCheckedInstruction(faucetAta, mint, ata, key.publicKey, amount, m.decimals));
      const ticketCost = slot ? BigInt(slot.seeds.length * slot.rentLamports) : 0n;
      if (slot) tx.add(...slot.seeds.flatMap((s) => allocateOnce(key.publicKey, s, slot.rentLamports)));
      solLamports = 0n; solNote = undefined;
      const target = solTargetLamports();
      if (target > 0n) {
        try {
          const before = gone;
          const [theirs, ours] = await Promise.all([balanceAt(conn, wallet, "confirmed"), balanceAt(conn, key.publicKey, "confirmed")]);
          // decided and reserved in one step: no other claim can read in between
          const t = solTopUp(BigInt(theirs), BigInt(ours) - ticketCost - held - (gone - before), target);
          if (t.lamports > 0n) { tx.add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: wallet, lamports: t.lamports })); solLamports = t.lamports; }
          else if (t.skipped) solNote = "The faucet is low on SOL, so no SOL was sent this time.";
        } catch {
          // USDC without SOL is of no use to a wallet that has none, and holding it takes the next claim away: nothing is sent, and the visitor asks again
          if (slot) for (const s of slot.seeds) using.delete(s);
          release(w); giveBack(); return { ok: false, status: 503, error: NO_ANSWER };
        }
      }
      freeSol = reserveSol(solLamports + TX_COST_MARGIN_LAMPORTS + ticketCost);
      tx.feePayer = key.publicKey;
      built = true;
      try { signature = await send(conn, tx, key); break; } catch (e) {
        const nothingMade = e instanceof ServerTxNotSentError || e instanceof ServerSignatureExecutionError;
        // another server took one of the tickets first: this grant made nothing, so it is built again on others
        const raced = slot && nothingMade && (await allocated(conn, key, slot.seeds).then((x) => x.some(Boolean), () => false));
        if (slot && nothingMade) for (const s of slot.seeds) using.delete(s);
        if (!raced || tries >= TICKET_TRIES) throw e;
        built = false; freeSol(); freeSol = () => {};
      }
    }
    freeSol();
    return { ok: true, signature, amount: amount.toString(), usdc: amount.toString(), solLamports: solLamports.toString(), ...(solNote ? { solNote } : {}) };
  } catch (e) {
    if (!built || e instanceof ServerTxNotSentError) { release(w); giveBack(); freeSol(); } // nothing left this server: nothing is counted
    else if (e instanceof ServerSignatureExecutionError) { release(w); freeSol(); } // it landed and failed: nothing was given, but the fee was paid, so the limits keep it
    else { hold(w, UNCONFIRMED_HOLD_MS, now); setTimeout(freeSol, UNCONFIRMED_HOLD_MS).unref?.(); return { ok: false, status: 502, error: FAUCET_UNCLEAR }; } // it may still land until its blockhash expires
    return { ok: false, status: 502, error: "the faucet transaction failed; try again" };
  } finally { open.delete(w); }
}
