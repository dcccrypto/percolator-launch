"use client";
/** What everybody has to read now, over the header, one line each: an incident, opens that are paused, a network that does not answer, a wallet that is or may be on another network, numbers that are old. Nothing else is ever put here. */
import { useContext, type FC } from "react";
import { ConnectionBar } from "@/components/layout/ConnectionBar";
import { useMaintenance } from "@/components/layout/MaintenanceBanner";
import { MainnetBetaBanner } from "@/components/layout/MainnetBetaBanner";
import { BetaGateBanner } from "@/components/beta/BetaGateBanner";
import { getNetwork } from "@/lib/config";
import { EXITS_STAY_OPEN_COPY, getRuntimeIncident } from "@/lib/maintenance";
import { DataAge, DataAgeStrip } from "../app/DataAgeStrip";
import { Strip } from "./Strip";
import { WrongNetwork } from "./WrongNetwork";

/** the line a test build carries says no more than the chip "Devnet, test money": it stands there. An incident, and anything that stops opening, is said here */
export const buildLine = (cfg: { active: boolean; blockWrites: boolean; message: string }): string | null => (cfg.active && !cfg.blockWrites && !getRuntimeIncident()?.active && getNetwork() === "devnet" ? cfg.message : null);

export const Notices: FC = () => {
  const cfg = useMaintenance(), age = useContext(DataAge);
  return (
    <>
      {cfg.active && buildLine(cfg) === null ? <Strip testid="maintenance-banner">{cfg.message}{cfg.blockWrites ? <span data-testid="maintenance-exits-open"> {EXITS_STAY_OPEN_COPY}</span> : null}</Strip> : null}
      <BetaGateBanner /><MainnetBetaBanner /><ConnectionBar /><WrongNetwork />
      {age ? <DataAgeStrip overdue={age.overdue} waiting={age.waiting} /> : null}
    </>
  );
};
