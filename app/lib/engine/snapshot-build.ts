/**
 * Server side of the cold-start snapshot (lib/engine/snapshot.ts): run the Lean app's first reads once, with a recording fetch, and return what the RPC answered.
 * The reads are the app's own code (adapter + add-on context + readMarketItems for a visitor with no wallet), so the keys match what a page asks for.
 * Nothing in here takes a parameter from the request: the call set is fixed, so the route cannot be used to run arbitrary RPC calls.
 */
import type { Connection } from "@solana/web3.js";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { readMarketItems, listIncomplete } from "./addons/views/read";
import { recordingFetch, MAX_SNAPSHOT_BYTES, type Snapshot } from "./snapshot";

/** `connect` builds the server's Connection with the given transport wrapper (lib/server-rpc getServerConnection), `manifest` = the deployment manifest json */
export async function buildSnapshot(a: { connect: (wrap: (f: typeof fetch) => typeof fetch) => Connection; manifest: unknown; now?: () => number }): Promise<Snapshot> {
  const entries: Record<string, unknown> = {};
  const conn = a.connect((f) => recordingFetch(f, entries));
  const adapter = await createEngineAdapter(conn, a.manifest);
  await adapter.info(); // the mint read the page makes first
  const add = await createAddonsContext(conn, adapter, a.manifest);
  // a read that swallowed a failure (a 429 on one scan) would leave holes in the file: such a snapshot is not published, the page does its own reads
  if (add && listIncomplete(await readMarketItems(add.ctx, null))) throw new Error("incomplete read");
  const snap: Snapshot = { v: 1, at: (a.now ?? Date.now)(), entries };
  if (JSON.stringify(snap).length > MAX_SNAPSHOT_BYTES) throw new Error("snapshot too large");
  return snap;
}
