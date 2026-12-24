/**
 * Companion program error ranges (specs/README.md bands plus later non-contiguous additions): launcher 900-919 + 1090-1099 +
 * 1130-1135, beta-gate 920-939 (+ 141-153 app copy), stake-buffer 940-959, feed-relay 960-979 + 980-981, nft-custody 980-999,
 * earn-tranche 1000-1019 + 1100-1117, risk-controller 1020-1039. Names come from the vendored clients' tables.
 *
 * FeedRelay (notUpgradeAuth 980, notPinnable 981) and PositionCustody (progMismatch 980, dexMismatch 981) share codes, so a code
 * alone is ambiguous there: pass the failing program (`programId`, from the tx logs "Program <id> failed: custom program error:
 * 0x3d4") and the lookup uses only that program's own table. Without it the result says "ambiguous: a.x | b.y (980)".
 */
import { COMPANION_ERROR_BANDS, describeCompanionError, type CompanionName } from "@percolator/lean";
import type { AddonDeployment } from "./deployment";

/**
 * The upgraded stack (`portfolio-v1`, EarnTranche v10): what a press can still be refused with after the app's own checks, in plain words, by press.
 * `vault` = codes of the liquidity vault behind the Earn vault (its lockup, 501, restarts with every deposit), the others are the Earn program's.
 */
export const EARN_REFUSALS: Readonly<Record<"deposit" | "collect" | "launch", { earn: Readonly<Record<number, string>>; vault: Readonly<Record<number, string>> }>> = {
  deposit: { earn: { 1100: "Deposits are taken only for a short time at the start of each round, and this one came too late. Nothing was deposited. Try again when they open." }, vault: {} },
  collect: {
    earn: {
      1007: "The higher-risk shares have to protect the lower-risk shares, and this is more than may leave now. Nothing was paid. Press Collect again to see what can be collected.",
      1012: "This withdrawal is not ready yet. Nothing was paid. Try again shortly.",
    },
    vault: { 501: "Somebody has just deposited, so the vault behind this one pays nothing for a moment. Nothing was paid. Try again shortly." },
  },
  launch: {
    earn: {
      1114: "The vault behind this one has a gain that is not paid yet. A batch can start once it is paid, or a day after it was first seen.",
      1117: "This vault pays every withdrawal by itself: there is no batch to start.",
    },
    vault: {},
  },
};

export type AddonProgram = "launcher" | "relay" | "custody" | "tranche" | "risk" | "gate" | "btranche" | "ltv";
export type AddonErrorBands = Readonly<Partial<Record<AddonProgram, { ranges: readonly (readonly [number, number])[]; names: Readonly<Record<string, number>> }>>>;

/** this app's short program names <-> the SDK's companion names */
const COMPANION_OF: Record<AddonProgram, CompanionName> = {
  launcher: "launcher", relay: "feedRelay", custody: "positionCustody", tranche: "earnTranche", risk: "riskController", gate: "betaGate", btranche: "bufferTranche", ltv: "longTailVault",
};
const ALIAS_OF = Object.fromEntries(Object.entries(COMPANION_OF).map(([k, v]) => [v, k])) as Record<CompanionName, AddonProgram>;

/** the SDK's tables (ranges + names of the vendored clients) under this app's program names */
export const ADDON_ERROR_BANDS: AddonErrorBands = Object.fromEntries(
  (Object.keys(COMPANION_OF) as AddonProgram[]).map((p) => [p, COMPANION_ERROR_BANDS[COMPANION_OF[p]]]),
);

const claims = (b: NonNullable<AddonErrorBands[AddonProgram]>, code: number) => b.ranges.some(([lo, hi]) => code >= lo && code <= hi);
// 913 is both badAdapter and badRelay: the first name wins (as before)
const nameOf = (b: NonNullable<AddonErrorBands[AddonProgram]>, code: number): string | null => Object.entries(b.names).find(([, v]) => v === code)?.[0] ?? null;
const label = (p: string, b: NonNullable<AddonErrorBands[AddonProgram]>, code: number) => `${p}.${nameOf(b, code) ?? `unnamed(${code})`}`;

/** "custody.notHolder (982)", "ambiguous: relay.x | custody.y (980)" when several programs claim the code and none is given, null when no program claims it */
export function resolveAddonError(bands: AddonErrorBands, code: number, program?: AddonProgram): string | null {
  if (program !== undefined) {
    const b = bands[program];
    return b && claims(b, code) ? `${label(program, b, code)} (${code})` : null;
  }
  const hits = (Object.entries(bands) as [AddonProgram, NonNullable<AddonErrorBands[AddonProgram]>][]).filter(([, b]) => claims(b, code));
  if (hits.length === 0) return null;
  if (hits.length === 1) return `${label(hits[0][0], hits[0][1], code)} (${code})`;
  return `ambiguous: ${hits.map(([p, b]) => label(p, b, code)).join(" | ")} (${code})`;
}

export const ADDON_ERROR_MIN = 900, ADDON_ERROR_MAX = 1135;
export const isAddonErrorCode = (c: number | null): c is number =>
  c !== null && Object.values(ADDON_ERROR_BANDS).some((b) => !!b && claims(b, c));

/** which companion a program id is, in this add-on deployment */
export function addonForProgram(dep: AddonDeployment | null | undefined, programId: string): AddonProgram | null {
  if (!dep) return null;
  if (dep.launcher?.program.toBase58() === programId) return "launcher";
  if (dep.feedRelay?.toBase58() === programId) return "relay";
  if (dep.custody?.program.toBase58() === programId) return "custody";
  if (dep.risk?.program.toBase58() === programId) return "risk";
  if (dep.tranches?.some((t) => t.program.toBase58() === programId) || dep.earn?.program.toBase58() === programId) return "tranche";
  if (dep.betaGate?.program?.toBase58() === programId) return "gate";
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
    const fails = [...parts.join("\n").matchAll(/Program (\w{32,44}) failed: custom program error: 0x([0-9a-f]+)/gi)].map((m) => ({ id: m[1], code: parseInt(m[2], 16) }));
    if (fails.length) return (code === null ? undefined : fails.find((f) => f.code === code))?.id ?? fails[fails.length - 1].id;
  }
  return null;
}

const COMPANION_LABEL: Record<AddonProgram, string> = {
  launcher: "Launcher", relay: "FeedRelay", custody: "PositionCustody", tranche: "EarnTranche", risk: "RiskController", gate: "BetaGate", btranche: "BufferTranche", ltv: "LongTailVault",
};
/** The base adapter's line prints a program it does not know as its first 8 characters ("BAxYmTYc… refused: ..."): when that program is a companion of this deployment, say its name. */
export function nameCompanionInLine(line: string, programId: string | undefined, dep: AddonDeployment | null | undefined): string {
  const prog = programId ? addonForProgram(dep, programId) : null;
  return prog && programId ? line.replace(`${programId.slice(0, 8)}…`, COMPANION_LABEL[prog]) : line;
}

/** "tranche.impaired (1006)" for a companion code, null for anything else. `programId` (+ the deployment) picks that program's own table (the SDK's `describeCompanionError(code, companion)`). */
export function addonErrorName(code: number, programId?: string, dep?: AddonDeployment | null): string | null {
  const program = programId ? addonForProgram(dep, programId) : null;
  const c = describeCompanionError(code, program ? COMPANION_OF[program] : undefined);
  if (!c) return null;
  if (c.companion) return `${ALIAS_OF[c.companion]}.${c.name} (${code})`;
  return `ambiguous: ${(c.candidates ?? []).map((h) => `${ALIAS_OF[h.companion!]}.${h.name}`).join(" | ")} (${code})`;
}

/** Name the custom error in a thrown tx error, dispatching on the failing program from its logs. Null when the error carries no code. */
export function addonErrorNameFor(e: unknown, dep: AddonDeployment | null | undefined, code: number | null = codeOf(e)): string | null {
  return code === null ? null : addonErrorName(code, failingProgramOf(e) ?? undefined, dep);
}
function codeOf(e: unknown): number | null {
  const text = [(e as { message?: unknown })?.message, ...(Array.isArray((e as { logs?: unknown })?.logs) ? (e as { logs: unknown[] }).logs : [])].map(String).join("\n");
  const m = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  return m ? parseInt(m[1], 16) : null;
}
