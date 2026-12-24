"use client";

import type { ReactNode } from "react";
import { isLeanEngine } from "@/lib/engine/config";
import { LeanEarnRisk } from "@/components/lean/app/pages";

/** Lean build: the Lean risk-disclosures page; any other build: the page passed as children, unchanged */
export function RiskSwitch({ children }: { children: ReactNode }) {
  return isLeanEngine() ? <LeanEarnRisk /> : <>{children}</>;
}
