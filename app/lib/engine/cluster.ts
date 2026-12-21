/**
 * Which cluster this build is for, and the checks that make a mis-pointed deployment fail closed. The same code serves devnet and mainnet-beta;
 * only environment and manifest change.
 *
 *   NEXT_PUBLIC_LEAN_CLUSTER     "devnet" | "mainnet-beta" (alias "mainnet") | "local" (a loopback validator). Build-time (inlined; literal read). Unset: NEXT_PUBLIC_DEFAULT_NETWORK
 *                                (devnet | mainnet), else devnet. If both are set they must agree (a conflict throws).
 *   NEXT_PUBLIC_LEAN_DEPLOYMENT_URL / NEXT_PUBLIC_LEAN_DEPLOYMENT   the manifest (existing): a stack manifest (percolator-lean-stack/1) or Toly's v2 shape
 *   APP_MAINNET_RPC_URLS / APP_DEVNET_RPC_URLS                      server-only RPC upstreams behind /api/rpc (lib/rpc-upstreams.ts)
 *   NEXT_PUBLIC_LEAN_PIN                                            the program ids, Dex, quote mint (and add-on ids) this build trusts, compiled in (lib/engine/pin.ts). Mandatory on mainnet-beta.
 *   NEXT_PUBLIC_LEAN_INDEXER_URL                                    history indexer (components/lean/HistoryPanel.tsx)
 *
 * Rules: a mainnet build refuses a manifest whose network is not mainnet-beta, whose genesisHash is not mainnet's, that carries any UNSET /
 * placeholder value or a mock mode, and any manifest naming no network at all; a devnet build refuses a mainnet manifest. The RPC the app
 * actually reads through (/api/rpc) must answer with the cluster's genesis hash before the engine adapter is built. No key is ever a
 * `NEXT_PUBLIC_*` value: lib/public-env-guard.ts removes any that looks like one from the build.
 */
import type { Connection } from "@solana/web3.js";

export type LeanCluster = "devnet" | "mainnet-beta" | "local";

export const LEAN_GENESIS: Readonly<Record<"devnet" | "mainnet-beta", string>> = Object.freeze({
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
});
const isPublicGenesis = (g: unknown) => g === LEAN_GENESIS.devnet || g === LEAN_GENESIS["mainnet-beta"];

export class ClusterMismatchError extends Error {
  constructor(message: string) { super(message); this.name = "ClusterMismatchError"; }
}

export function normalizeLeanCluster(raw: unknown): LeanCluster | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "devnet") return "devnet";
  if (v === "mainnet" || v === "mainnet-beta") return "mainnet-beta";
  if (v === "local") return "local"; // a loopback validator (e2e): only when asked for explicitly
  return null;
}

/** The cluster of this build. Reads the env literally (Next inlines only `process.env.NEXT_PUBLIC_X` written out in full). */
export function leanCluster(env: { lean?: string; net?: string } = { lean: process.env.NEXT_PUBLIC_LEAN_CLUSTER, net: process.env.NEXT_PUBLIC_DEFAULT_NETWORK }): LeanCluster {
  const lean = env.lean?.trim() ? normalizeLeanCluster(env.lean) : null;
  if (env.lean?.trim() && !lean) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_CLUSTER must be devnet | mainnet-beta | local, got "${env.lean}"`);
  const net = env.net?.trim() ? normalizeLeanCluster(env.net) : null;
  // `local` is a flavour of a non-mainnet build: the test environment sets DEFAULT_NETWORK=devnet next to it
  if (lean && net && lean !== net && !(lean === "local" && net === "devnet")) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_CLUSTER (${lean}) and NEXT_PUBLIC_DEFAULT_NETWORK (${net}) disagree: refusing`);
  return lean ?? net ?? "devnet";
}

const isUnset = (v: unknown) => v === "UNSET" || (typeof v === "string" && /^<[^>]*>$/.test(v));
function unsetPaths(o: unknown, path = ""): string[] {
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => unsetPaths(v, path ? `${path}.${k}` : k));
  return isUnset(o) ? [path] : [];
}
function mockPaths(o: unknown, path = ""): string[] {
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => (/mock/i.test(k) ? [path ? `${path}.${k}` : k] : mockPaths(v, path ? `${path}.${k}` : k)));
  return typeof o === "string" && /mock/i.test(o) ? [path] : [];
}

/** Throws ClusterMismatchError unless `manifest` is for `cluster`. Accepts a stack manifest (`network`) and Toly's v2 manifest (`cluster`). */
export function assertManifestCluster(manifest: unknown, cluster: LeanCluster = leanCluster()): void {
  if (!manifest || typeof manifest !== "object") throw new ClusterMismatchError("the Lean manifest is not an object");
  const m = manifest as Record<string, unknown>;
  const names = [m.network, m.cluster].filter((x) => x !== undefined && x !== null); // both keys, when both are present, must agree with the build
  if (!names.length) {
    if (cluster === "mainnet-beta") throw new ClusterMismatchError("the manifest names no network; a mainnet-beta build needs one");
  } else {
    for (const named of names) {
      const n = normalizeLeanCluster(named);
      if (!n) throw new ClusterMismatchError(`the manifest names an unknown network (${JSON.stringify(named)})`);
      if (n !== cluster) throw new ClusterMismatchError(`this build is for ${cluster} but the manifest is for ${n}: refusing`);
    }
  }
  if (m.genesisHash !== undefined && m.genesisHash !== null) {
    if (cluster === "local" ? isPublicGenesis(m.genesisHash) : m.genesisHash !== LEAN_GENESIS[cluster]) throw new ClusterMismatchError(`the manifest's genesisHash is not ${cluster}'s: refusing`);
  } else if (cluster === "mainnet-beta") throw new ClusterMismatchError("the manifest carries no genesisHash; a mainnet-beta build needs it");
  if (cluster === "mainnet-beta") {
    const unset = unsetPaths(m);
    if (unset.length) throw new ClusterMismatchError(`the mainnet-beta manifest still has ${unset.length} UNSET value(s) (first: ${unset[0]})`);
    const mock = mockPaths(m);
    if (mock.length) throw new ClusterMismatchError(`the mainnet-beta manifest carries a mock mode (${mock[0]})`);
  }
}

/** The RPC the app reads through must be the build's cluster (the primary behind /api/rpc is the operator's own setting and is not vetted by the proxy). */
const checkedConnections = new WeakMap<object, LeanCluster>();
export async function assertConnectionCluster(connection: Pick<Connection, "getGenesisHash">, cluster: LeanCluster = leanCluster()): Promise<void> {
  if (checkedConnections.get(connection) === cluster) return; // one genesis request per Connection: the adapter is rebuilt on every manifest / connection change
  let g: string;
  try { g = await connection.getGenesisHash(); } catch { throw new ClusterMismatchError("the RPC did not answer the cluster check (getGenesisHash): refusing to continue"); }
  if (cluster === "local" ? isPublicGenesis(g) : g !== LEAN_GENESIS[cluster]) throw new ClusterMismatchError(`the RPC is not ${cluster} (genesis ${g.slice(0, 8)}...): refusing`);
  checkedConnections.set(connection, cluster);
}

/** devnet-only features (the test-USDC faucet) */
export const isDevnetCluster = (c: LeanCluster = leanCluster()): boolean => c === "devnet";
