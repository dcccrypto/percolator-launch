/**
 * Stream-backed account reads for the price feed (perf plan e2e-latency-plan-1208 §3.1, ops #159).
 *
 * Wraps a web3.js Connection so `getMultipleAccountsInfo` / `getAccountInfo` are served from an account stream
 * (percolator-shared StreamPool: WS now, gRPC by config) instead of a timer poll per cycle. A key is first read
 * through the base path (which also yields its owner), then subscribed; after that its bytes come from stream
 * updates. Safety rails, so a stream can never serve a wrong or silently stale price:
 *   - no active stream source  -> every read goes to the base path (behaviour = the old poll);
 *   - an entry older than `maxAgeMs` without a stream event is re-read through the base path (bounded staleness);
 *   - after every (re)subscribe all keys are re-read once through the base path (closes the subscribe gap);
 *   - updates with an older slot than the cached one are dropped.
 * `onChange(key)` fires on every stream update so the caller can price immediately (event-driven, not timed).
 * Every other Connection method passes through unchanged.
 */
import { PublicKey, type AccountInfo, type Commitment, type Connection } from "@solana/web3.js";

export interface AccountStreamLike {
  start(keys: readonly string[], onUpdate: (u: { pubkey: string; slot: number; data: string; source: string }) => void): Promise<() => void | Promise<void>>;
  activeSource(): { id: string; kind: string } | null;
  /** Source switches since start (failovers and returns to a preferred source). */
  readonly switches?: number;
}

/** Base read path: a Connection, or anything with the same getMultipleAccountsInfo (e.g. a multi-RPC pool adapter). */
export interface BaseReader {
  getMultipleAccountsInfo(pks: PublicKey[], commitment?: Commitment): Promise<(AccountInfo<Buffer> | null)[]>;
  /** Same read with the response's context slot, so a base read older than the cached stream data is not applied. */
  getMultipleAccountsInfoAndContext?(
    pks: PublicKey[],
    commitment?: Commitment,
  ): Promise<{ context: { slot: number }; value: (AccountInfo<Buffer> | null)[] }>;
}

interface Entry {
  info: AccountInfo<Buffer>;
  slot: number;
  at: number;
  /** Last read through the connection (not a stream update); keys not read for a while are dropped from the watch set. */
  readAt: number;
}

export interface StreamedConnectionOptions {
  maxAgeMs?: number;
  resubscribeDebounceMs?: number;
  now?: () => number;
  onChange?: (key: string) => void;
  /** Drop a key from the watch set when it has not been read for this long (default 10 min). */
  wantedTtlMs?: number;
}

export interface StreamedStats {
  streamHits: number;
  baseReads: number;
  updates: number;
  resubscribes: number;
  activeSource: string | null;
  switches: number;
  keys: number;
}

export function createStreamedConnection(
  conn: Connection,
  stream: AccountStreamLike,
  base: BaseReader = conn,
  o: StreamedConnectionOptions = {},
): { connection: Connection; stats: () => StreamedStats; prune: () => void; stop: () => Promise<void> } {
  const now = o.now ?? Date.now;
  const wantedTtlMs = o.wantedTtlMs ?? 10 * 60_000;
  const maxAgeMs = o.maxAgeMs ?? 30_000;
  const debounce = o.resubscribeDebounceMs ?? 200;
  const cache = new Map<string, Entry>();
  const wanted = new Map<string, number>(); // key -> when it was first wanted
  let subscribed = new Set<string>();
  let stopStream: (() => void | Promise<void>) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const s = { streamHits: 0, baseReads: 0, updates: 0, resubscribes: 0 };

  const onUpdate = (u: { pubkey: string; slot: number; data: string }) => {
    const e = cache.get(u.pubkey);
    if (!e || u.slot < e.slot) return; // unknown owner yet, or older than what we hold
    e.info = { ...e.info, data: Buffer.from(u.data, "base64") };
    e.slot = u.slot;
    e.at = now();
    s.updates++;
    o.onChange?.(u.pubkey);
  };

  async function readBase(keys: string[], commitment?: Commitment): Promise<Map<string, AccountInfo<Buffer> | null>> {
    const out = new Map<string, AccountInfo<Buffer> | null>();
    if (keys.length === 0) return out;
    s.baseReads++;
    const pks = keys.map((k) => new PublicKey(k));
    let infos: (AccountInfo<Buffer> | null)[];
    let baseSlot: number | null = null;
    if (base.getMultipleAccountsInfoAndContext) {
      const r = await base.getMultipleAccountsInfoAndContext(pks, commitment ?? "confirmed");
      infos = r.value;
      baseSlot = typeof r.context?.slot === "number" ? r.context.slot : null;
    } else {
      infos = await base.getMultipleAccountsInfo(pks, commitment ?? "confirmed");
    }
    const t = now();
    keys.forEach((k, i) => {
      const info = infos[i] ?? null;
      const prev = cache.get(k);
      // N2: a base read (confirmed, maybe from a lagging provider) must not overwrite newer stream data.
      if (prev && baseSlot !== null && baseSlot < prev.slot) {
        out.set(k, prev.info);
        return;
      }
      out.set(k, info);
      if (info) cache.set(k, { info, slot: baseSlot ?? prev?.slot ?? 0, at: t, readAt: prev?.readAt ?? t });
      else if (prev) cache.delete(k);
    });
    return out;
  }

  function scheduleResubscribe(): void {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void resubscribe();
    }, debounce);
  }

  let chain: Promise<void> = Promise.resolve();
  /** Serialised: a second call waits for the first, then re-checks whether the key set still differs (N3). */
  function resubscribe(): Promise<void> {
    chain = chain.then(doResubscribe, doResubscribe);
    return chain;
  }

  async function doResubscribe(): Promise<void> {
    // N4: keys not read through the connection for wantedTtlMs (removed markets, one-off reads) leave the watch set.
    const cutoff = now() - wantedTtlMs;
    for (const [k, addedAt] of [...wanted]) {
      const e = cache.get(k);
      if (Math.max(addedAt, e?.readAt ?? 0) < cutoff) wanted.delete(k);
    }
    const keys = [...wanted.keys()];
    if (keys.length === subscribed.size && keys.every((k) => subscribed.has(k))) return;
    const old = stopStream;
    stopStream = null;
    if (old) await old();
    s.resubscribes++;
    try {
      stopStream = await stream.start(keys, onUpdate);
      subscribed = new Set(keys);
      // Close the gap between the first read and the subscription.
      await readBase(keys).catch(() => undefined);
    } catch {
      subscribed = new Set();
    }
  }

  async function getMany(pks: PublicKey[], commitment?: Commitment): Promise<(AccountInfo<Buffer> | null)[]> {
    const keys = pks.map((p) => p.toBase58());
    const live = stream.activeSource() !== null;
    const t = now();
    const miss: string[] = [];
    for (const k of keys) {
      if (!wanted.has(k)) {
        wanted.set(k, t);
        scheduleResubscribe();
      }
      const e = cache.get(k);
      if (e) e.readAt = t;
      if (!(live && subscribed.has(k) && e && t - e.at < maxAgeMs)) miss.push(k);
    }
    const fresh = await readBase(miss, commitment);
    return keys.map((k) => {
      if (fresh.has(k)) return fresh.get(k) ?? null;
      s.streamHits++;
      return cache.get(k)?.info ?? null;
    });
  }

  const connection = new Proxy(conn, {
    get(target, prop, recv) {
      if (prop === "getMultipleAccountsInfo") return (pks: PublicKey[], c?: Commitment) => getMany(pks, c);
      if (prop === "getAccountInfo") return async (pk: PublicKey, c?: Commitment) => (await getMany([pk], c))[0] ?? null;
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as Connection;

  return {
    connection,
    /** Re-check the watch set (drops keys not read for wantedTtlMs). */
    prune: () => scheduleResubscribe(),
    stats: () => ({ ...s, activeSource: stream.activeSource()?.id ?? null, switches: stream.switches ?? 0, keys: subscribed.size }),
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (stopStream) await stopStream();
    },
  };
}

/** Multi-RPC base reader over a percolator-shared RpcPool `read` (failover, budgets, hedging live there). */
/**
 * `maxStaleSlots` (default 10): the shared pool is strict about slots across ALL reads, so parallel reads of
 * different accounts on providers a slot apart reject each other. Per-account freshness is enforced in the
 * cache instead (an update with an older slot than the cached one is dropped).
 */
export function poolBaseReader(
  pool: { read<T>(method: string, params: unknown[], opts?: { maxStaleSlots?: number }): Promise<T> },
  maxStaleSlots = 10,
): BaseReader {
  return {
    async getMultipleAccountsInfoAndContext(pks, commitment) {
      const out: (AccountInfo<Buffer> | null)[] = [];
      let slot = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pks.length; i += 100) {
        const chunk = pks.slice(i, i + 100);
        const r = await pool.read<{ context?: { slot: number }; value: Array<{ data: [string, string]; owner: string; lamports: number; executable: boolean; rentEpoch?: number } | null> }>(
          "getMultipleAccounts",
          [chunk.map((p) => p.toBase58()), { encoding: "base64", commitment: commitment ?? "confirmed" }],
          { maxStaleSlots },
        );
        if (typeof r.context?.slot === "number") slot = Math.min(slot, r.context.slot);
        for (const a of r.value) {
          out.push(a ? { data: Buffer.from(a.data[0], "base64"), owner: new PublicKey(a.owner), lamports: a.lamports, executable: a.executable, rentEpoch: a.rentEpoch } : null);
        }
      }
      return { context: { slot: Number.isFinite(slot) ? slot : 0 }, value: out };
    },
    async getMultipleAccountsInfo(pks, commitment) {
      return (await this.getMultipleAccountsInfoAndContext!(pks, commitment)).value;
    },
  };
}
