/**
 * Persistence of an in-flight launch so a page reload can finish it.
 *
 * WHAT IS STORED (one JSON entry per launch, key `percolator:lean:launch:<launcher cfg>:<wallet>:<record>`, plus an index entry per wallet):
 *   - public data: the creator's wallet address, the record / market addresses, the chosen inputs (feed keys, rates, price as decimal strings), step flags, signatures;
 *   - secret keys of the THROWAWAY accounts a not-yet-landed step still has to sign with, and only those:
 *       record + market keys until step 1 lands, the oracle cfg key (OracleAdapter cfg or FeedRelay cfg) until step 2 lands (create + init + pool + crank + activate, one transaction).
 *     These accounts only sign their own creation; the wallet's key is never stored. Once a step lands its keys are dropped.
 *   - the entry is removed when step 2 lands (Activate; a user token's market has no Activate). On resume the chain decides what already landed (reconcile), not the stored flags.
 * Default store: localStorage in the browser, in memory elsewhere (private mode / quota fall back to memory).
 */
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { companions, parseAdapterConfig } from "@percolator/lean";
import { newLaunchSession, type LaunchFeed, type LaunchInputs, type LaunchSession } from "./plans";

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
    v: 2, creator: s.creator.toBase58(), record: s.record.publicKey.toBase58(), market: s.market.publicKey.toBase58(), oracleCfg: s.adapter.publicKey.toBase58(),
    done: s.done, signatures: s.signatures, unsettled: s.unsettled,
    secrets: { record: s.done[0] ? null : b58s(s.record), market: s.done[0] ? null : b58s(s.market), oracleCfg: s.done[1] ? null : b58s(s.adapter) },
    inputs: {
      feed: { label: i.feed.label, symbol: i.feed.symbol, feed: i.feed.feed.toBase58(), feedType: i.feed.feedType, feedId: i.feed.feedId.toString("hex"), shard: i.feed.shard, kind: i.feed.kind, token: i.feed.token },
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
      if (e.v !== 2) continue; // a v1 entry (Launcher v5, 3 steps) cannot be finished against the v10 program
      const inputs: LaunchInputs = {
        feed: { label: i.feed.label, symbol: i.feed.symbol, feed: new PublicKey(i.feed.feed), feedType: i.feed.feedType, feedId: Buffer.from(i.feed.feedId, "hex"), shard: i.feed.shard ?? 0, ...(i.feed.kind === "pushfeed" ? { kind: i.feed.kind, token: i.feed.token } : {}) } as LaunchFeed,
        initPrice: BigInt(i.initPrice), imBps: BigInt(i.imBps), mmBps: BigInt(i.mmBps), liqFeeBps: BigInt(i.liqFeeBps), tradeFeeBps: BigInt(i.tradeFeeBps),
        maxMoveBps: BigInt(i.maxMoveBps), maxOi: BigInt(i.maxOi), maxStaleness: BigInt(i.maxStaleness), minMm: BigInt(i.minMm), oracleClass: i.oracleClass,
      };
      const s = newLaunchSession(inputs, wallet);
      // the throwaway accounts: a landed step's keys were dropped, its address is all that is needed (nothing signs for it again)
      const sec = e.secrets;
      s.record = sec.record ? kp(sec.record) : addressOnly(e.record); s.market = sec.market ? kp(sec.market) : addressOnly(e.market);
      s.adapter = sec.oracleCfg ? kp(sec.oracleCfg) : addressOnly(e.oracleCfg);
      s.done = e.done; s.signatures = e.signatures;
      if (e.unsettled) s.unsettled = { until: e.unsettled.until ?? null };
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

/**
 * align the session with the chain: step 1 landed iff the record exists; step 2 iff record.verified != 0 (the oracle cfg is created, initialised and activated in one
 * transaction). A user token's market is never activated: its step 2 landed iff the adapter cfg (`adapterProgram`) is bound to this market and has cranked a price.
 */
export async function reconcileLaunch(conn: Connection, s: LaunchSession, launcher: PublicKey, commitment: "processed" | "confirmed" = "confirmed", adapterProgram?: PublicKey): Promise<void> {
  const push = s.inputs.feed.kind === "pushfeed";
  const [info, adp] = await conn.getMultipleAccountsInfo([s.record.publicKey, ...(push ? [s.adapter.publicKey] : [])], commitment);
  // only a real MarketRecord (owned by the launcher, for this market and creator) counts: anyone can send lamports to the address, and that must not read as "step 1 landed"
  let rec: ReturnType<typeof companions.launcher.parseMarketRecord> | null = null;
  if (info && info.owner.equals(launcher)) { try { rec = companions.launcher.parseMarketRecord(Buffer.from(info.data)); } catch { rec = null; } }
  const ok = !!rec && rec.market.equals(s.market.publicKey) && rec.creator.equals(s.creator);
  s.done[0] = s.done[0] || ok;
  if (s.done[0]) delete s.unsettled;
  let second = ok && rec!.verified !== 0;
  if (push) {
    second = false;
    if (ok && adp && adapterProgram && adp.owner.equals(adapterProgram)) {
      try { const a = parseAdapterConfig(Buffer.from(adp.data)); second = a.market.equals(s.market.publicKey) && a.ewmaPrice > 0n; } catch { /* not initialised */ }
    }
  }
  s.done[1] = s.done[1] || second;
}

/**
 * Where a sent but unconfirmed step 1 stands. "gone" only when the chain is past the last block that could include it AND the record is still not there (the
 * height is read first, so a landing at or below it is visible to the read after it).
 */
export async function settleLaunch(conn: Connection, s: LaunchSession, launcher: PublicKey, adapterProgram?: PublicKey): Promise<"landed" | "gone" | "unknown"> {
  if (!s.unsettled) return s.done[0] ? "landed" : "gone";
  // a blockhash read now expires no earlier than the one the transaction was signed with
  const until = s.unsettled.until ?? (await conn.getLatestBlockhash("confirmed")).lastValidBlockHeight;
  s.unsettled = { until };
  const height = await conn.getBlockHeight("finalized");
  await reconcileLaunch(conn, s, launcher, "confirmed", adapterProgram);
  if (s.done[0]) return "landed";
  return height > until ? "gone" : "unknown";
}
