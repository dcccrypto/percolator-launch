/**
 * One read cycle of the Market limits poll over a Connection that batches: account reads the cycle already knows are answered from memory,
 * `prefetch` fills many accounts with ONE getMultipleAccountsInfo (100 keys per call, the RPC limit), and getSlot is read once. Each Connection call is one
 * HTTP request to the /api/rpc proxy (600 per minute per IP), so a per-market getAccountInfo loop grows with the market count; this does not.
 * Anything not prefetched still works (a plain read), it just costs a request.
 */
import type { AccountInfo, Commitment, Connection, PublicKey } from "@solana/web3.js";

type Info = AccountInfo<Buffer> | null;
export const MAX_KEYS_PER_CALL = 100;
export const RETRY_MS = 500;

export interface CycleConnection extends Connection {
  /** one batched read of every key not known yet (chunks of 100) */
  prefetch(keys: readonly PublicKey[], commitment?: Commitment): Promise<void>;
  /** remember an account already returned by another read (e.g. getProgramAccounts) */
  seed(key: PublicKey, info: Info): void;
}

export function cycleConnection(conn: Connection): CycleConnection {
  const known = new Map<string, Info>();
  let slot: Promise<number> | null = null;
  const prefetch = async (keys: readonly PublicKey[], commitment: Commitment = "confirmed") => {
    // in address order, not the caller's: a program scan can answer in another order, and above 100 keys that changes which keys share a call, so a
    // visitor's page asked for calls the shared page file (built by this same code) does not hold and went to the RPC for them
    const missing = [...new Map(keys.filter((k) => !known.has(k.toBase58())).map((k) => [k.toBase58(), k]))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, k]) => k);
    for (let i = 0; i < missing.length; i += MAX_KEYS_PER_CALL) {
      const chunk = missing.slice(i, i + MAX_KEYS_PER_CALL);
      // One retry of a failed chunk, then the error goes to the caller (SWR retries with backoff). It must NOT fall through to one request per account: on a
      // rate-limited RPC that turned one failed batch into ~40 single reads (measured on the hosted preview), which made the rate limit worse.
      let infos: Info[];
      try { infos = await conn.getMultipleAccountsInfo(chunk, commitment); } catch { await new Promise((r) => setTimeout(r, RETRY_MS)); infos = await conn.getMultipleAccountsInfo(chunk, commitment); }
      chunk.forEach((k, j) => known.set(k.toBase58(), infos[j] ?? null));
    }
  };
  const over: Record<string, unknown> = {
    prefetch, seed: (k: PublicKey, i: Info) => { known.set(k.toBase58(), i); },
    // an account read once in this cycle (e.g. the launcher's FeedRegistry, asked for by every candidate market) is not read again in it
    getAccountInfo: async (k: PublicKey, c?: unknown) => {
      const id = k.toBase58();
      if (known.has(id)) return known.get(id)!;
      const info = await conn.getAccountInfo(k, c as Commitment);
      known.set(id, info);
      return info;
    },
    getMultipleAccountsInfo: async (ks: PublicKey[], c?: unknown) => { await prefetch(ks, (c as Commitment) ?? "confirmed"); return ks.map((k) => known.get(k.toBase58()) ?? null); },
    // a failed slot read is not remembered: the next caller asks again (as it would without the cycle)
    getSlot: (c?: unknown) => (slot ??= conn.getSlot(c as Commitment).catch((e) => { slot = null; throw e; })),
  };
  return new Proxy(conn, { get: (t, p, r) => (p in over ? over[p as string] : (() => { const v = Reflect.get(t, p, r); return typeof v === "function" ? v.bind(t) : v; })()) }) as CycleConnection;
}

/**
 * A Connection for ONE plan (one transaction being built): the accounts the builder is about to read, one after the other, are fetched first in ONE batched read
 * (one round trip instead of up to seven), and the builder's own reads of them are answered from that. Fresh by construction: the batch is read at the start of the plan,
 * and the answers are used only by this plan (the object is dropped with it). A failed batch is not an error: the builder then reads each account itself, as before.
 */
export async function prefetchedConnection(conn: Connection, keys: readonly PublicKey[], commitment: Commitment = "confirmed", opts: { slot?: boolean } = {}): Promise<CycleConnection> {
  const c = cycleConnection(conn);
  // `slot`: ask for the slot in the same breath, so it joins the batch's HTTP request instead of costing a round trip of its own later (the connection remembers it for this plan)
  if (opts.slot) c.getSlot(commitment).catch(() => {});
  try { await c.prefetch(keys, commitment); } catch { /* plain reads follow */ }
  return c;
}
