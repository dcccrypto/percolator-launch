/**
 * Engine switch. One build-time value, literal reads only (Next inlines `process.env.NEXT_PUBLIC_*` only when it is
 * written out in full).
 *
 *   NEXT_PUBLIC_PERCOLATOR_ENGINE   "lean" | "rust"   (anything else, unset or empty = "rust": the rollback default)
 *   NEXT_PUBLIC_LEAN_DEPLOYMENT     inline JSON of a Lean deployment manifest (public keys only; abi "v2")
 *   NEXT_PUBLIC_LEAN_DEPLOYMENT_URL same manifest served over HTTP (e.g. /lean-deployment.json); used when the inline value is unset
 *   NEXT_PUBLIC_LEAN_RPC_URL        RPC endpoint for the Lean cluster (default: the app's configured RPC, getConfig().rpcUrl)
 */
import type { EngineKind } from "./types";

let override: EngineKind | null = null;
/** Test seam: `null` = read the environment. */
export function __setEngineForTest(v: EngineKind | null): void { override = v; }

export function getEngineKind(): EngineKind {
  if (override) return override;
  return process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE?.trim().toLowerCase() === "lean" ? "lean" : "rust";
}
export const isLeanEngine = (): boolean => getEngineKind() === "lean";

export const leanDeploymentInline = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT?.trim() || undefined;
export const leanDeploymentUrl = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT_URL?.trim() || undefined;
export const leanRpcUrl = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_RPC_URL?.trim() || undefined;
