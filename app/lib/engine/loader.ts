/**
 * Builds the active adapter. Kept apart from index.ts so the rust path never imports @percolator/lean: this module
 * is only loaded (dynamic import) when the engine is "lean".
 */
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";
import { getEngineKind, leanDeploymentInline, leanDeploymentUrl } from "./config";
import { takeBootManifest } from "./snapshot";
import type { EngineAdapter } from "./types";
import { RustLegacyAdapter } from "./rust";
import { isStackManifest, leanManifestFromStack } from "./addons/deployment";
import { assertConnectionCluster, assertManifestCluster, leanCluster } from "./cluster";
import { assertCoreRules } from "./core-rules";
import { assertAccountPin, assertDeploymentPin } from "./pin";
import { NOT_CLOSED, isClosedDex } from "./closed-dex";

export async function loadLeanDeploymentJson(): Promise<unknown> {
  const inline = leanDeploymentInline();
  if (inline) return JSON.parse(inline);
  const url = leanDeploymentUrl();
  const early = await takeBootManifest(); // the <head> script fetched it while the JS loaded (lib/engine/snapshot.ts); null = fetch it here
  if (early) return early;
  if (!url) throw new Error("Lean engine selected but no deployment is configured (NEXT_PUBLIC_LEAN_DEPLOYMENT or NEXT_PUBLIC_LEAN_DEPLOYMENT_URL)");
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`Lean deployment manifest ${url}: HTTP ${r.status}`);
  return r.json();
}

export async function createEngineAdapter(connection: Connection, manifest?: unknown): Promise<EngineAdapter> {
  if (getEngineKind() !== "lean") return new RustLegacyAdapter();
  // fail closed before anything is built: the manifest and the RPC must both be this build's cluster (lib/engine/cluster.ts).
  // The RPC check (one getGenesisHash round trip) starts now, beside the code download and the manifest download (instead of after them, three serial waits); all are awaited before the adapter is built.
  const cluster = leanCluster();
  const connectionChecked = assertConnectionCluster(connection, cluster);
  connectionChecked.catch(() => {}); // a rejection is raised below, where it is awaited; this only stops an unhandled-rejection report meanwhile
  const rawLoading = manifest ?? loadLeanDeploymentJson();
  Promise.resolve(rawLoading).catch(() => {});
  // the dollar token is read beside that check too, as soon as the manifest names it: one round trip less before the page's first own data. It counts only in an adapter that passed every check below
  const early = Promise.resolve(rawLoading).then(async (m): Promise<{ of: string; info: AccountInfo<Buffer> | null } | null> => { const of = (m as { mint?: unknown } | null)?.mint; return typeof of === "string" ? { of, info: await connection.getAccountInfo(new PublicKey(of), "confirmed") } : null; }).catch(() => null);
  const { LeanAdapter, leanDeploymentOf } = await import("./lean");
  const raw = await rawLoading;
  assertManifestCluster(raw, cluster);
  assertCoreRules(raw);
  await connectionChecked;
  const lean = leanManifestOf(raw);
  const deployment = leanDeploymentOf(lean);
  // the ids the manifest names must be the ones this build pins (mandatory on mainnet-beta): a served manifest cannot swap the programs (audit M-1)
  assertDeploymentPin(deployment, cluster);
  // and so must its account-level ids (markets, price feed accounts, AMM vault): pin.accounts, mandatory on mainnet-beta when listed
  assertAccountPin(lean, cluster);
  if (!isClosedDex(raw, deployment)) throw new Error(NOT_CLOSED);
  return new LeanAdapter(connection, deployment, early);
}

/** a stack manifest (e2e/stack, schema percolator-lean-stack/1) carries the base deployment in its `legacy` block; any other manifest is the Toly v2 shape already */
export const leanManifestOf = (m: unknown): unknown => (isStackManifest(m) ? leanManifestFromStack(m) : m);
