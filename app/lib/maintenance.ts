/**
 * Maintenance mode and the incident banner.
 *
 * v22dev item 15: the pause NEVER blocks an exit. With writes paused, only risk-increasing actions are refused
 * (opening or growing a position, depositing, creating a market or account, staking/bonding/Earn deposits): their
 * hooks call `assertOpensAllowed()` before the wallet is asked. Closing, reducing, withdrawing and claiming are never
 * checked, and `sendTx` itself no longer refuses anything (it cannot tell an exit from an open). This app pause is a UX
 * switch, not a security control: the on-chain gate is.
 *
 * Two sources, merged (either one can turn the banner or the pause ON):
 *  1. Build time (a toggle is a redeploy):
 *       NEXT_PUBLIC_MAINTENANCE=1                 show the banner
 *       NEXT_PUBLIC_MAINTENANCE_MESSAGE="…"       banner text (optional)
 *       NEXT_PUBLIC_MAINTENANCE_BLOCK_WRITES=1    also pause opens and deposits (exits stay open)
 *  2. Runtime, no redeploy: /api/incident serves the JSON at the server env INCIDENT_CONFIG_URL
 *     (`{ "active": true, "message": "…", "pauseOpens": true }`); the banner polls it (components/layout/MaintenanceBanner.tsx)
 *     and calls `setRuntimeIncident`. Editing that JSON flips the banner/pause on the next poll.
 * `MAINTENANCE_DEFAULT` is the committed fallback for when env can't be set.
 */
export interface MaintenanceConfig {
  active: boolean;
  message: string;
  /** Pause risk-increasing actions (opens, deposits). Exits are never paused. Name kept for the env var. */
  blockWrites: boolean;
}

export const DEFAULT_MAINTENANCE_MESSAGE =
  "Scheduled maintenance: the playground is moving to a new program deployment. New positions and deposits are paused; your funds are not affected.";

/** Appended to the banner whenever opens are paused, so nobody thinks their funds are stuck. */
export const EXITS_STAY_OPEN_COPY = "You can still close, reduce, withdraw and claim.";

/** Committed fallback (edit + redeploy if env vars are unavailable). */
export const MAINTENANCE_DEFAULT: MaintenanceConfig = { active: false, message: DEFAULT_MAINTENANCE_MESSAGE, blockWrites: false };

/** Longest runtime incident message shown (characters); longer text is cut. */
export const MAX_INCIDENT_MESSAGE_CHARS = 400;

export interface RuntimeIncident {
  active: boolean;
  message: string | null;
  pauseOpens: boolean;
}

function flag(v: string | undefined): boolean | null {
  const t = v?.trim().toLowerCase();
  if (!t) return null;
  if (t === "1" || t === "true" || t === "on" || t === "yes") return true;
  if (t === "0" || t === "false" || t === "off" || t === "no") return false;
  return null;
}

/**
 * Validate the runtime incident JSON. Anything malformed reads as "no incident" (the build-time config still applies).
 * The message is plain text (React escapes it), trimmed and capped.
 */
export function parseRuntimeIncident(raw: unknown): RuntimeIncident {
  const off: RuntimeIncident = { active: false, message: null, pauseOpens: false };
  if (!raw || typeof raw !== "object") return off;
  const o = raw as Record<string, unknown>;
  if (o.active !== true) return off;
  const msg = typeof o.message === "string" ? o.message.trim().slice(0, MAX_INCIDENT_MESSAGE_CHARS) : "";
  return { active: true, message: msg || null, pauseOpens: o.pauseOpens === true };
}

let runtimeIncident: RuntimeIncident | null = null;
const listeners = new Set<() => void>();

/** Set by the banner's poll of /api/incident (null = no runtime source / not read yet). */
export function setRuntimeIncident(next: RuntimeIncident | null): void {
  const same =
    (next === null && runtimeIncident === null) ||
    (next !== null && runtimeIncident !== null && next.active === runtimeIncident.active && next.message === runtimeIncident.message && next.pauseOpens === runtimeIncident.pauseOpens);
  runtimeIncident = next;
  if (!same) listeners.forEach((l) => l());
}

export function getRuntimeIncident(): RuntimeIncident | null {
  return runtimeIncident;
}

export function subscribeMaintenance(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getMaintenanceConfig(): MaintenanceConfig {
  const buildActive = flag(process.env.NEXT_PUBLIC_MAINTENANCE) ?? MAINTENANCE_DEFAULT.active;
  const buildBlock = buildActive && (flag(process.env.NEXT_PUBLIC_MAINTENANCE_BLOCK_WRITES) ?? MAINTENANCE_DEFAULT.blockWrites);
  const buildMessage = process.env.NEXT_PUBLIC_MAINTENANCE_MESSAGE?.trim() || MAINTENANCE_DEFAULT.message;
  const rt = runtimeIncident?.active ? runtimeIncident : null;
  if (!rt) return { active: buildActive, message: buildMessage, blockWrites: buildBlock };
  return {
    active: true,
    // The runtime incident is the newer word; fall back to the build message when it has none.
    message: rt.message ?? buildMessage,
    blockWrites: buildBlock || rt.pauseOpens,
  };
}

export const MAINTENANCE_ERROR_PREFIX = "Opening positions and deposits are paused";

export class MaintenanceError extends Error {
  constructor(
    message = `${MAINTENANCE_ERROR_PREFIX} for maintenance. Nothing was sent. ${EXITS_STAY_OPEN_COPY}`,
  ) {
    super(message);
    this.name = "MaintenanceError";
  }
}

/**
 * Call at the start of every RISK-INCREASING action, before anything is built or signed. Never call it on a close,
 * reduce, withdraw or claim path: exits are never paused.
 */
export function assertOpensAllowed(): void {
  if (getMaintenanceConfig().blockWrites) throw new MaintenanceError();
}
