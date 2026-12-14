/**
 * Persistence of an in-flight launch so a page reload can finish it.
 *
 * WHAT IS STORED (one JSON entry per launch, key `percolator:lean:launch:<launcher cfg>:<wallet>:<record>`, plus an index entry per wallet):
 *   - public data: the creator's wallet address, the record / market addresses, the chosen inputs (feed keys, rates, price as decimal strings), step flags, signatures;
 *   - secret keys of the THROWAWAY accounts a not-yet-landed step still has to sign with, and only those:
 *       record + market keys until step 1 lands, the oracle cfg key (OracleAdapter cfg or FeedRelay cfg) until step 2 lands.
 *     These accounts only sign their own creation; the wallet's key is never stored. Once a step lands its keys are dropped.
 *   - the entry is removed when step 3 (Activate) lands. On resume the chain decides what already landed (reconcile), not the stored flags.
 * Default store: localStorage in the browser, in memory elsewhere (private mode / quota fall back to memory).
 */
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { newLaunchSession, type KnownFeed, type LaunchInputs, type LaunchSession } from "./plans";

export interface LaunchStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

export const memoryLaunchStore = (): LaunchStore => {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};
export const browserLaunchStore = (): LaunchStore => {
  const mem = memoryLaunchStore();
  const ls = (): Storage | null => { try { return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null; } catch { return null; } };
  return {
    get: (k) => { try { return ls()?.getItem(k) ?? mem.get(k); } catch { return mem.get(k); } },
    set: (k, v) => { mem.set(k, v); try { ls()?.setItem(k, v); } catch { /* quota / private mode: memory copy serves this session */ } },
    remove: (k) => { mem.remove(k); try { ls()?.removeItem(k); } catch { /* ignore */ } },
  };
};

const PREFIX = "percolator:lean:launch:";
const entryKey = (cfg: PublicKey, wallet: PublicKey, record: PublicKey) => `${PREFIX}${cfg.toBase58()}:${wallet.toBase58()}:${record.toBase58()}`;
const indexKey = (cfg: PublicKey, wallet: PublicKey) => `${PREFIX}index:${cfg.toBase58()}:${wallet.toBase58()}`;
const b58s = (k: Keypair) => Buffer.from(k.secretKey).toString("base64");
const kp = (s: string) => Keypair.fromSecretKey(Uint8Array.from(Buffer.from(s, "base64")));

export function saveLaunch(store: LaunchStore, cfg: PublicKey, s: LaunchSession): void {
  const i = s.inputs, key = entryKey(cfg, s.creator, s.record.publicKey);
  const entry = {
    v: 1, creator: s.creator.toBase58(), record: s.record.publicKey.toBase58(), market: s.market.publicKey.toBase58(), oracleCfg: s.adapter.publicKey.toBase58(),
    done: s.done, signatures: s.signatures,
    secrets: { record: s.done[0] ? null : b58s(s.record), market: s.done[0] ? null : b58s(s.market), oracleCfg: s.done[1] ? null : b58s(s.adapter) },
    inputs: {
      feed: { label: i.feed.label, symbol: i.feed.symbol, feed: i.feed.feed.toBase58(), feedType: i.feed.feedType, owner: i.feed.owner.toBase58(), feedId: i.feed.feedId.toString("hex"), adapterCfg: i.feed.adapterCfg.toBase58() },
      initPrice: i.initPrice.toString(), imBps: i.imBps.toString(), mmBps: i.mmBps.toString(), liqFeeBps: i.liqFeeBps.toString(), tradeFeeBps: i.tradeFeeBps.toString(),
      maxMoveBps: i.maxMoveBps.toString(), maxOi: i.maxOi.toString(), maxStaleness: i.maxStaleness.toString(), minMm: i.minMm.toString(), oracleClass: i.oracleClass ?? 0,
    },
  };
  store.set(key, JSON.stringify(entry));
  const idx: string[] = JSON.parse(store.get(indexKey(cfg, s.creator)) ?? "[]");
  if (!idx.includes(entry.record)) store.set(indexKey(cfg, s.creator), JSON.stringify([...idx, entry.record]));
}

export function clearLaunch(store: LaunchStore, cfg: PublicKey, s: LaunchSession): void {
  store.remove(entryKey(cfg, s.creator, s.record.publicKey));
  const ik = indexKey(cfg, s.creator), idx: string[] = JSON.parse(store.get(ik) ?? "[]").filter((r: string) => r !== s.record.publicKey.toBase58());
  idx.length ? store.set(ik, JSON.stringify(idx)) : store.remove(ik);
}

/** the wallet's unfinished launches under this launcher cfg (entries with a missing secret are dropped: nothing left to sign with) */
export function loadLaunches(store: LaunchStore, cfg: PublicKey, wallet: PublicKey): LaunchSession[] {
  const out: LaunchSession[] = [];
  for (const rec of JSON.parse(store.get(indexKey(cfg, wallet)) ?? "[]") as string[]) {
    const raw = store.get(`${PREFIX}${cfg.toBase58()}:${wallet.toBase58()}:${rec}`);
    if (!raw) continue;
    try {
      const e = JSON.parse(raw), i = e.inputs;
      const inputs: LaunchInputs = {
        feed: { label: i.feed.label, symbol: i.feed.symbol, feed: new PublicKey(i.feed.feed), feedType: i.feed.feedType, owner: new PublicKey(i.feed.owner), feedId: Buffer.from(i.feed.feedId, "hex"), adapterCfg: new PublicKey(i.feed.adapterCfg) } as KnownFeed,
        initPrice: BigInt(i.initPrice), imBps: BigInt(i.imBps), mmBps: BigInt(i.mmBps), liqFeeBps: BigInt(i.liqFeeBps), tradeFeeBps: BigInt(i.tradeFeeBps),
        maxMoveBps: BigInt(i.maxMoveBps), maxOi: BigInt(i.maxOi), maxStaleness: BigInt(i.maxStaleness), minMm: BigInt(i.minMm), oracleClass: i.oracleClass,
      };
      const s = newLaunchSession(inputs, wallet);
      // the throwaway accounts: a landed step's keys were dropped, its address is all that is needed (nothing signs for it again)
      const sec = e.secrets;
      s.record = sec.record ? kp(sec.record) : addressOnly(e.record); s.market = sec.market ? kp(sec.market) : addressOnly(e.market);
      s.adapter = sec.oracleCfg ? kp(sec.oracleCfg) : addressOnly(e.oracleCfg);
      s.done = e.done; s.signatures = e.signatures;
      out.push(s);
    } catch { /* corrupt entry: ignore */ }
  }
  return out;
}
/** a Keypair stand-in that carries only the address; signing with it would throw, and no plan asks it to once its step has landed */
function addressOnly(addr: string): Keypair {
  const pub = new PublicKey(addr);
  return { publicKey: pub, get secretKey(): Uint8Array { throw new Error("secret key not stored: this account's step already landed"); } } as unknown as Keypair;
}

/** align the session with the chain: step 1 landed iff the record exists, step 2 iff the oracle cfg exists, step 3 iff record.verified != 0 */
export async function reconcileLaunch(conn: Connection, s: LaunchSession): Promise<void> {
  const [rec, cfg] = await conn.getMultipleAccountsInfo([s.record.publicKey, s.adapter.publicKey], "confirmed");
  s.done[0] = s.done[0] || !!rec;
  // the oracle cfg account is created in step 2 together with its init (and the pool) in one transaction: it exists iff step 2 landed
  s.done[1] = s.done[1] || !!cfg;
  s.done[2] = s.done[2] || (!!rec && rec.data.length >= 6 && rec.data[5] !== 0);
}
