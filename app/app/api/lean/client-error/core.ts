/** Server half of the Sentry fallback: limits and the webhook message. See lib/obs/client-error.ts. */
import { fingerprint, type ClientErrorReport } from "@/lib/obs/client-error";

export const enabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.LEAN_ERROR_FALLBACK === "1";
/** optional ops Discord webhook (https only; anything else = log only) */
export function errorWebhook(env: NodeJS.ProcessEnv = process.env): string | null {
  const u = env.LEAN_ERROR_WEBHOOK?.trim();
  return u && /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(u) ? u : null;
}

const perCaller = new Map<string, number[]>();
const all: number[] = [];
const seenAt = new Map<string, number>();
const hook: number[] = [];
export function resetErrorLimits(): void { perCaller.clear(); all.length = 0; seenAt.clear(); hook.length = 0; batchCaller.clear(); batchAll.length = 0; }

const batchCaller = new Map<string, number[]>();
const batchAll: number[] = [];
/** batches: a page sends a few, a whole office behind one address a few hundred. Per instance, and the address is only held in memory for the window */
export function batchLimitOk(caller: string | null, now = Date.now(), per = 300, overall = 6_000): boolean {
  while (batchAll.length && now - batchAll[0]! >= 3_600_000) batchAll.shift();
  if (batchAll.length >= overall) return false;
  if (caller) {
    const l = (batchCaller.get(caller) ?? []).filter((t) => now - t < 3_600_000);
    if (l.length >= per) { batchCaller.set(caller, l); return false; }
    l.push(now); batchCaller.set(caller, l);
    if (batchCaller.size > 5000) for (const [k, v] of batchCaller) if (!v.some((t) => now - t < 3_600_000)) batchCaller.delete(k);
  }
  batchAll.push(now); return true;
}

/** 20 per caller per hour, 600 per hour overall (per instance). The caller key is only held in memory for the window. */
export function logLimitOk(caller: string | null, now = Date.now(), per = 20, overall = 600): boolean {
  while (all.length && now - all[0]! >= 3_600_000) all.shift();
  if (all.length >= overall) return false;
  if (caller) {
    const l = (perCaller.get(caller) ?? []).filter((t) => now - t < 3_600_000);
    if (l.length >= per) { perCaller.set(caller, l); return false; }
    l.push(now); perCaller.set(caller, l);
    if (perCaller.size > 5000) for (const [k, v] of perCaller) if (!v.some((t) => now - t < 3_600_000)) perCaller.delete(k);
  }
  all.push(now); return true;
}

/** Discord: the same error at most once per 10 minutes, at most 20 messages per hour overall (the log line is not limited by this) */
export function discordLimitOk(r: ClientErrorReport, now = Date.now(), perFp = 600_000, overall = 20): boolean {
  while (hook.length && now - hook[0]! >= 3_600_000) hook.shift();
  if (hook.length >= overall) return false;
  const f = fingerprint(r), t = seenAt.get(f);
  if (t !== undefined && now - t < perFp) return false;
  seenAt.set(f, now); hook.push(now);
  if (seenAt.size > 500) for (const [k, v] of seenAt) if (now - v >= perFp) seenAt.delete(k);
  return true;
}

export function webhookBody(r: ClientErrorReport, release: string): { content: string; allowed_mentions: { parse: never[] } } {
  const head = `**devnet app error (${r.kind})** ${r.page || "/"}${release ? ` build ${release.slice(0, 8)}` : ""}`;
  // message and stack both inside one code block (nothing renders as markdown or a link); cut to fit BEFORE the closing fence is added
  const inner = `${r.message}\n${r.stack}`.replace(/`/g, "'").slice(0, 1900 - head.length - 12);
  return { content: `${head}\n\`\`\`\n${inner}\n\`\`\``, allowed_mentions: { parse: [] } };
}
