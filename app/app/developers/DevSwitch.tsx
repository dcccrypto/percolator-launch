"use client";

import type { ReactNode } from "react";
import { isLeanEngine } from "@/lib/engine/config";
import { LeanDevelopers } from "@/components/lean/app/pages";

/** the Lean build shows the deployment's developer page; every other build shows the existing content */
export function DevSwitch({ children }: { children: ReactNode }) {
  return isLeanEngine() ? <LeanDevelopers /> : <>{children}</>;
}
