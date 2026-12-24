/**
 * v22dev item 14: the beta-gate build flag and the routes it hides. No imports: the middleware (Edge) uses this.
 * `NEXT_PUBLIC_BETA_GATE=1` only on a deployment pointed at a `beta-gate` wrapper build (out/dev-gate-abi.md).
 */
export function isBetaGateEnabled(): boolean {
  const v = process.env.NEXT_PUBLIC_BETA_GATE;
  return v === "1" || v === "true";
}

/**
 * On a beta-gate deployment InitMarket is admin-only on chain (Custom 146, ABI §5), so the create flows are hidden
 * (middleware redirect + nav) instead of failing at the last step.
 */
export const BETA_GATE_BLOCKED_PATHS = ["/create", "/my-markets"] as const;

export function isBetaGateBlockedPath(path: string, betaGate: boolean): boolean {
  return betaGate && BETA_GATE_BLOCKED_PATHS.some((p) => path === p || path.startsWith(p + "/"));
}
