/**
 * Server side of the cold-start snapshot (lib/engine/snapshot.ts): run the Lean app's first reads once, with a recording fetch, and return what the RPC answered.
 * The reads are the app's own code (adapter + add-on context + readMarketItems for a visitor with no wallet), so the keys match what a page asks for.
 * Nothing in here takes a parameter from the request: the call set is fixed, so the route cannot be used to run arbitrary RPC calls.
 */
import type { Connection } from "@solana/web3.js";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { readMarketItems, listIncomplete } from "./addons/views/read";
import { recordingFetch, MAX_SNAPSHOT_BYTES, type Snapshot, type SnapshotPage } from "./snapshot";
import { invalidateReads } from "./poll";
import { resetRentCache } from "./rent";
import type { AddonsContext } from "./addons/context";

/** what a page reads on top of the market list, with no wallet: the page's own functions, so the keys match. A read that fails is left out (the page asks for it itself). */
const PAGE_READS: Record<SnapshotPage, (ctx: AddonsContext, vault: () => Promise<unknown>) => Promise<unknown>> = {
  create: async (ctx) => {
    if (!ctx.dep.launcher) return;
    const L = await import("./addons/launcher");
    return Promise.allSettled([L.listLauncherMarkets(ctx), L.launchEnv(ctx, null), ...L.listKnownFeeds(ctx).map((f) => L.readFeedState(ctx, f.feed))]);
  },
  earn: async (ctx, vault) => {
    const [t, b, s] = await Promise.all([import("./addons/earn/tranche"), import("./addons/btranche/tranche"), import("./addons/earn/stake")]);
    return Promise.allSettled([vault(), t.readTranches(ctx, null), b.readCards(ctx, null), ...s.stakeMarkets(ctx).map((m) => s.readStakeView(ctx, m.symbol, null))]);
  },
};

/** Waits before one refused read is asked again, and the most one build may wait in all (the route has 20 s, and may build twice). */
const READ_RETRY_MS = [400, 900, 1_800], WAIT_BUDGET_MS = 5_000;
/** A free RPC refuses single reads for a moment (HTTP 429): ask that read again, instead of failing the file and starting every read over. Reads only: a build sends nothing. */
export function retryRefusedReads(inner: typeof fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): typeof fetch {
  let left = WAIT_BUDGET_MS;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    for (let i = 0; ; i++) {
      const res = await inner(input, init), ms = READ_RETRY_MS[i];
      if (res.status !== 429 || ms === undefined || ms > left) return res;
      left -= ms;
      await sleep(ms);
    }
  }) as typeof fetch;
}

/** `connect` builds the server's Connection with the given transport wrapper (lib/server-rpc getServerConnection), `manifest` = the deployment manifest json */
export async function buildSnapshot(a: { connect: (wrap: (f: typeof fetch) => typeof fetch) => Connection; manifest: unknown; page?: SnapshotPage | null; now?: () => number }): Promise<Snapshot> {
  const entries: Record<string, unknown> = {};
  // the scans are shared in memory for a minute (sharedRead): on a server that built a file before, they would not be asked again, so they would be missing from this one
  invalidateReads();
  resetRentCache(); // the same for rent sizes: only the first file had them, and every visitor of /create then asked for them
  const conn = a.connect((f) => recordingFetch(retryRefusedReads(f), entries));
  const adapter = await createEngineAdapter(conn, a.manifest);
  await adapter.info(); // the mint read the page makes first
  const add = await createAddonsContext(conn, adapter, a.manifest);
  // a read that swallowed a failure (a 429 on one scan) would leave holes in the file: such a snapshot is not published, the page does its own reads
  if (add && listIncomplete(await readMarketItems(add.ctx, null))) throw new Error("incomplete read");
  if (add && a.page) await PAGE_READS[a.page](add.ctx, () => adapter.getVault(undefined));
  const snap: Snapshot = { v: 1, at: (a.now ?? Date.now)(), entries };
  if (JSON.stringify(snap).length > MAX_SNAPSHOT_BYTES) throw new Error("snapshot too large");
  return snap;
}
