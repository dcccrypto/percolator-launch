/**
 * Companion program error ranges (specs/README.md bands plus later non-contiguous additions): launcher 900-919 + 1090-1099 +
 * 1130-1135, feed-relay 960-981, risk-controller 1020-1039. Names come from the SDK's tables; those of the opening stake's lock (1400-1411) from its client here.
 *
 * A code alone can be claimed by more than one program: pass the failing program (`programId`, from the tx logs "Program <id> failed: custom
 * program error: 0x3d4") and the lookup uses only that program's own table.
 */
import { describeCompanionError, type CompanionName } from "@percolator/lean";
import type { AddonDeployment } from "./deployment";
import { LOCK_ERRORS } from "./launcher/lock";

export type AddonProgram = "launcher" | "relay" | "risk";

/** this app's short program names <-> the SDK's companion names */
const COMPANION_OF: Record<AddonProgram, CompanionName> = {
  launcher: "launcher", relay: "feedRelay", risk: "riskController",
};
const ALIAS_OF = Object.fromEntries(Object.entries(COMPANION_OF).map(([k, v]) => [v, k])) as Record<CompanionName, AddonProgram>;

/** which companion a program id is, in this add-on deployment */
export function addonForProgram(dep: AddonDeployment | null | undefined, programId: string): AddonProgram | null {
  if (!dep) return null;
  if (dep.launcher?.program.toBase58() === programId) return "launcher";
  if (dep.feedRelay?.toBase58() === programId) return "relay";
  if (dep.risk?.program.toBase58() === programId) return "risk";
  return null;
}

/**
 * The program that raised a custom error ("Program <id> failed: custom program error: 0x.."), from logs / message / cause chain. An error inside a CPI is
 * logged by the inner program first and then by every caller that passes it on with the same code, so the origin is the FIRST failure line that carries
 * the transaction's code (`code`, default: the code in the error); when no line carries it (a caller returned a code of its own) the last line is used.
 */
export function failingProgramOf(e: unknown, code: number | null = codeOf(e)): string | null {
  for (let o: unknown = e, i = 0; o !== undefined && o !== null && i < 6; i++, o = (o as { cause?: unknown })?.cause) {
    const parts: string[] = [];
    if (typeof o === "object") {
      const x = o as { message?: unknown; logs?: unknown };
      if (Array.isArray(x.logs)) parts.push(...x.logs.map(String));
      if (typeof x.message === "string") parts.push(x.message);
    } else parts.push(String(o));
    const fails = [...parts.join("\n").matchAll(/^[\s"']*Program (\w{32,44}) failed: custom program error: 0x([0-9a-f]+)/gim)].map((m) => ({ id: m[1], code: parseInt(m[2], 16) }));
    if (fails.length) return (code === null ? undefined : fails.find((f) => f.code === code))?.id ?? fails[fails.length - 1].id;
  }
  return null;
}

const COMPANION_LABEL: Record<AddonProgram, string> = {
  launcher: "Launcher", relay: "FeedRelay", risk: "RiskController",
};
/** The base adapter's line prints a program it does not know as its first 8 characters ("BAxYmTYc… refused: ..."): when that program is a companion of this deployment, say its name. */
export function nameCompanionInLine(line: string, programId: string | undefined, dep: AddonDeployment | null | undefined): string {
  const prog = programId ? addonForProgram(dep, programId) : null;
  return prog && programId ? line.replace(`${programId.slice(0, 8)}…`, COMPANION_LABEL[prog]) : line;
}

/** "launcher.badAdapter (913)" for a companion code, null for anything else. `programId` (+ the deployment) picks that program's own table (the SDK's `describeCompanionError(code, companion)`). */
export function addonErrorName(code: number, programId?: string, dep?: AddonDeployment | null): string | null {
  if (programId && dep?.openingStake?.program.toBase58() === programId) return LOCK_ERRORS[code] ? `openingStake.${LOCK_ERRORS[code]} (${code})` : null;
  const program = programId ? addonForProgram(dep, programId) : null;
  const c = describeCompanionError(code, program ? COMPANION_OF[program] : undefined);
  if (!c) return null;
  // the SDK may know programs this app does not use: they are not named
  return c.companion && ALIAS_OF[c.companion] ? `${ALIAS_OF[c.companion]}.${c.name} (${code})` : null;
}

function codeOf(e: unknown): number | null {
  const text = [(e as { message?: unknown })?.message, ...(Array.isArray((e as { logs?: unknown })?.logs) ? (e as { logs: unknown[] }).logs : [])].map(String).join("\n");
  const m = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  return m ? parseInt(m[1], 16) : null;
}
