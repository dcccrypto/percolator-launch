/**
 * Builds the active adapter. Kept apart from index.ts so the rust path never imports @percolator/lean: this module
 * is only loaded (dynamic import) when the engine is "lean".
 */
import type { Connection } from "@solana/web3.js";
import { getEngineKind, leanDeploymentInline, leanDeploymentUrl } from "./config";
import type { EngineAdapter } from "./types";
import { RustLegacyAdapter } from "./rust";

export async function loadLeanDeploymentJson(): Promise<unknown> {
  const inline = leanDeploymentInline();
  if (inline) return JSON.parse(inline);
  const url = leanDeploymentUrl();
  if (!url) throw new Error("Lean engine selected but no deployment is configured (NEXT_PUBLIC_LEAN_DEPLOYMENT or NEXT_PUBLIC_LEAN_DEPLOYMENT_URL)");
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`Lean deployment manifest ${url}: HTTP ${r.status}`);
  return r.json();
}

export async function createEngineAdapter(connection: Connection, manifest?: unknown): Promise<EngineAdapter> {
  if (getEngineKind() !== "lean") return new RustLegacyAdapter();
  const [{ LeanAdapter }, { deploymentFromManifest }] = await Promise.all([import("./lean"), import("@percolator/lean")]);
  return new LeanAdapter(connection, deploymentFromManifest(manifest ?? (await loadLeanDeploymentJson())));
}
