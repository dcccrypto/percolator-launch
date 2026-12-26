"use client";
/** What everybody has to read now, over the header, one line each: an incident, opens that are paused, a network that does not answer, numbers that are old. Nothing else is ever put here. */
import { useContext, type FC, type ReactNode } from "react";
import { ConnectionBar } from "@/components/layout/ConnectionBar";
import { useMaintenance } from "@/components/layout/MaintenanceBanner";
import { MainnetBetaBanner } from "@/components/layout/MainnetBetaBanner";
import { BetaGateBanner } from "@/components/beta/BetaGateBanner";
import { getNetwork } from "@/lib/config";
import { EXITS_STAY_OPEN_COPY, getRuntimeIncident } from "@/lib/maintenance";
import { DataAge, DataAgeStrip } from "../app/DataAgeStrip";

export const Strip: FC<{ children: ReactNode; testid?: string }> = ({ children, testid }) => (
  <div data-testid={testid} data-obs="off" role="alert" className="shrink-0 border-b border-warn/30 bg-warn/10 px-3 py-1 text-center text-[12px] font-medium leading-[18px] text-warn">{children}</div>
);
/** the line a test build carries says no more than the chip "Devnet, test money": it stands there. An incident, and anything that stops opening, is said here */
export const buildLine = (cfg: { active: boolean; blockWrites: boolean; message: string }): string | null => (cfg.active && !cfg.blockWrites && !getRuntimeIncident()?.active && getNetwork() === "devnet" ? cfg.message : null);

export const Notices: FC = () => {
  const cfg = useMaintenance(), age = useContext(DataAge);
  return (
    <>
      {cfg.active && buildLine(cfg) === null ? <Strip testid="maintenance-banner">{cfg.message}{cfg.blockWrites ? <span data-testid="maintenance-exits-open"> {EXITS_STAY_OPEN_COPY}</span> : null}</Strip> : null}
      <BetaGateBanner /><MainnetBetaBanner /><ConnectionBar />
      {age ? <DataAgeStrip overdue={age.overdue} waiting={age.waiting} /> : null}
    </>
  );
};
