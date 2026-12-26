/** Where a launch stands, read from the chain. Nothing the page remembers decides what is sent next: a record, a relay account and a risk controller each exist or do not. */
import { Keypair, PublicKey } from "@solana/web3.js";
import { STATUS, companions, parseMarket } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { LAUNCH_SOL_LAMPORTS } from "../launcher/open";
import { marketCostsMore } from "../launcher/token-costs";
import type { FeesTo } from "../launcher/earnings";
import type { TokenChoices } from "./terms";

const { launcher: L, feedRelay: F } = companions;
/** nothing | the market exists without a price | it has a price and its buffer, and is not open | open for trading | it ended before it opened */
export type TokenLaunchStage = "none" | "market" | "priced" | "closed";
export interface TokenLaunchState { stage: TokenLaunchStage; market?: PublicKey; maxOi?: bigint; /** the feed its relay reads (from "priced" on) */ feed?: PublicKey; relay?: PublicKey; /** its price step landed, and with it the loss buffer went in */ buffered?: boolean; /** made with terms this app does not show a market with: nobody would find it */ oldTerms?: boolean }

export async function readTokenLaunch(ctx: AddonsContext, creator: PublicKey, record: PublicKey): Promise<TokenLaunchState> {
  const l = ctx.dep.launcher!, prog = ctx.dep.feedRelay!, ri = await ctx.conn.getAccountInfo(record, "confirmed");
  if (!ri || !ri.owner.equals(l.program)) return { stage: "none" }; // lamports alone are no record
  const rec = L.parseMarketRecord(Buffer.from(ri.data));
  if (!rec.creator.equals(creator) || rec.oracleClass !== L.ORACLE_CLASS.feedRelay) throw new Error("This market was not started here by this wallet, so it cannot be finished here.");
  const relay = rec.adapterCfg, [mi, ci] = await ctx.conn.getMultipleAccountsInfo([rec.market, relay], "confirmed");
  let m: ReturnType<typeof parseMarket> | null = null;
  try { m = mi ? parseMarket(Buffer.from(mi.data)) : null; } catch { m = null; }
  const buffered = !!ci && ci.owner.equals(prog);
  if (!m || m.status !== STATUS.ACTIVE) return { stage: "closed", market: rec.market, buffered };
  const base = { market: rec.market, maxOi: m.maxOi, relay, buffered, ...(marketCostsMore(m, null) ? { oldTerms: true } : {}) };
  return ci && buffered ? { ...base, stage: "priced", feed: F.parseRelayCfg(Buffer.from(ci.data)).sourceAccount } : { ...base, stage: "market" };
}

/* ------------------------------------------------------------------ launches in flight, so that a reload can finish them
 * `relay` is the key of the market's empty price account. It has one use, signing the price step; after that the account belongs to the program and the key opens nothing.
 * It holds no money and no right before it either: the program accepts only the fixed terms of a user market (982, 983). It is forgotten as soon as the market has its price. */
export interface PendingLaunch { record: string; market: string; mint: string; symbol: string; relay: number[]; at: number; /** the last block that can still include the first transaction, moved on while its approval is open (flow.ts whileOpen); null = not known yet */ until: number | null; /** what the creator chose, atoms as text: finishing it later must not use other numbers */ chose?: { spreadBps: string; lpAmount: string; bufAmount: string; maxLevX100?: string; feesTo?: string } }
export interface PendingStore { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void }
const keyOf = (cfg: PublicKey, wallet: PublicKey) => `percolator:token-launch:v1:${cfg.toBase58()}:${wallet.toBase58()}`;
const isPending = (x: unknown): x is PendingLaunch => { const p = x as PendingLaunch; return !!p && [p.record, p.market, p.mint].every((k) => { try { return new PublicKey(k).toBase58() === k; } catch { return false; } }) && typeof p.at === "number" && Array.isArray(p.relay) && p.relay.length === 32; };
const isFeesTo = (x: unknown): x is FeesTo => x === "wallet" || x === "buffer" || x === "liquidity";
/** the creator's own choices of a launch that stopped; null for one that was written down without them */
export function choicesOf(p: Pick<PendingLaunch, "chose">): TokenChoices | null {
  try { return p.chose ? { spreadBps: BigInt(p.chose.spreadBps), lpAmount: BigInt(p.chose.lpAmount), bufAmount: BigInt(p.chose.bufAmount), ...(p.chose.maxLevX100 ? { maxLevX100: BigInt(p.chose.maxLevX100) } : {}), ...(isFeesTo(p.chose.feesTo) ? { feesTo: p.chose.feesTo } : {}) } : null; } catch { return null; }
}
export const relaySeedOf = (k: Keypair): number[] => [...k.secretKey.subarray(0, 32)];
export const relayOf = (p: PendingLaunch): Keypair => Keypair.fromSeed(Uint8Array.from(p.relay));
export function pendingLaunches(store: PendingStore, cfg: PublicKey, wallet: PublicKey): PendingLaunch[] {
  try { const v = JSON.parse(store.get(keyOf(cfg, wallet)) ?? "[]") as unknown; return Array.isArray(v) ? v.filter(isPending) : []; } catch { return []; }
}
export function keepPending(store: PendingStore, cfg: PublicKey, wallet: PublicKey, p: PendingLaunch): void {
  store.set(keyOf(cfg, wallet), JSON.stringify([p, ...pendingLaunches(store, cfg, wallet).filter((x) => x.record !== p.record)].slice(0, 10)));
}
export function dropPending(store: PendingStore, cfg: PublicKey, wallet: PublicKey, record: string): void {
  const rest = pendingLaunches(store, cfg, wallet).filter((x) => x.record !== record);
  if (rest.length) store.set(keyOf(cfg, wallet), JSON.stringify(rest)); else store.remove(keyOf(cfg, wallet));
}

/** rent of the market's seven accounts and the fees, with room for a busy network. The feed's own rent comes on top when it has none yet */
export const TOKEN_LAUNCH_SOL = LAUNCH_SOL_LAMPORTS;

/** the rent of a token's price feed is on its way (or waits for the wallet): until this block it is not paid a second time */
const rentKey = (feed: PublicKey) => `percolator:feed-rent:v1:${feed.toBase58()}`;
export const rentUntil = (store: PendingStore, feed: PublicKey): number | null => { const v = Number(store.get(rentKey(feed)) ?? NaN); return Number.isFinite(v) ? v : null; };
/** A wallet window is open for the rent, as of this moment (ms): the page that opened it says so again and again, so when it is reloaded or closed the word gets old by itself. Nothing is signed yet */
const ASKING = "asking:";
export const askingRent = (store: PendingStore, feed: PublicKey): number | null => { const v = store.get(rentKey(feed)); return v?.startsWith(ASKING) ? Number(v.slice(ASKING.length)) || 0 : null; };
export const keepAsking = (store: PendingStore, feed: PublicKey, now: number): void => store.set(rentKey(feed), `${ASKING}${now}`);
export const keepRent = (store: PendingStore, feed: PublicKey, until: number): void => store.set(rentKey(feed), String(until));
export const dropRent = (store: PendingStore, feed: PublicKey): void => store.remove(rentKey(feed));
