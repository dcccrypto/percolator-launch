"use client";
/** The rules of the programs on the chain (views/programs-now.ts), asked again every half minute. Until an answer is there, and without a deployment: the words that promise less. */
import useSWR from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { readProgramRules, RULES_KEPT_MS, UNKNOWN_RULES, type ProgramRules } from "@/lib/engine/addons/views/programs-now";

export function useProgramRules(ctx: AddonsContext | null | undefined): ProgramRules & { again: () => void } {
  const swr = useSWR(ctx?.dep ? ["program-rules", String(ctx.dep.risk?.program), String(ctx.dep.launcher?.program), String(ctx.dep.openingStake?.program)] : null, () => readProgramRules(ctx!), { refreshInterval: RULES_KEPT_MS });
  return { ...(ctx && swr.data ? swr.data : UNKNOWN_RULES), again: () => void swr.mutate() };
}
