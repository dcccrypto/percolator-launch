"use client";

import { useEffect, useState } from "react";
import {
  EXITS_STAY_OPEN_COPY,
  getMaintenanceConfig,
  parseRuntimeIncident,
  setRuntimeIncident,
  subscribeMaintenance,
} from "@/lib/maintenance";

export const INCIDENT_PATH = "/api/incident";
export const INCIDENT_POLL_MS = 60_000;

/** One read of the runtime incident (app/api/incident). A failed read keeps the last known state. */
export async function pollIncidentOnce(fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const res = await fetchImpl(INCIDENT_PATH, { cache: "no-store" });
    if (!res.ok) return;
    setRuntimeIncident(parseRuntimeIncident(await res.json()));
  } catch {
    // Keep the last state: a flaky read must not flap the banner.
  }
}

/**
 * Site-wide maintenance / incident banner (lib/maintenance.ts). Not dismissible by design.
 * v22dev item 15: also reads the runtime incident (no redeploy), and says exits still work whenever opens are paused.
 */
export function MaintenanceBanner() {
  const [, setTick] = useState(0);
  useEffect(() => subscribeMaintenance(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (typeof fetch !== "function") return;
    void pollIncidentOnce();
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void pollIncidentOnce();
    }, INCIDENT_POLL_MS);
    return () => clearInterval(id);
  }, []);

  const cfg = getMaintenanceConfig();
  if (!cfg.active) return null;
  return (
    <div
      data-testid="maintenance-banner"
      data-obs="off"
      data-block-writes={cfg.blockWrites ? "1" : "0"}
      role="alert"
      className="w-full border-b border-[var(--warning)]/30 bg-[var(--warning)]/10 px-4 py-2 text-center text-[11px] font-medium text-[var(--warning)]"
    >
      {cfg.message}
      {cfg.blockWrites ? <span data-testid="maintenance-exits-open"> {EXITS_STAY_OPEN_COPY}</span> : null}
    </div>
  );
}
