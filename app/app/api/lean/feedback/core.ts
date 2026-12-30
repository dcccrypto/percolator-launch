/**
 * Devnet feedback: POST /api/lean/feedback { message, page?, wallet?, kind? } -> a Discord webhook message (env LEAN_FEEDBACK_WEBHOOK, a private channel) and one
 * structured log line. Off (503) without the webhook. Same-origin only, short plain text only, per-address and overall limits, no mentions.
 * The address of the sender is never stored or forwarded.
 */
export const MAX_MESSAGE = 1500;
export const MIN_MESSAGE = 8;
export const MAX_BODY = 8_000;
export const KINDS = ["bug", "idea", "other"] as const;
export type FeedbackKind = (typeof KINDS)[number];
export interface Feedback { message: string; page: string; wallet: string; kind: FeedbackKind }

const HOUR = 3_600_000, hits = new Map<string, number[]>();
export function resetFeedbackLimits(): void { hits.clear(); all.length = 0; }
const all: number[] = [];
/** 5 per address per hour, 300 per hour overall (per instance; a webhook has its own limit behind this) */
export function feedbackLimitOk(caller: string | null, now = Date.now(), perCaller = 5, overall = 300): boolean {
  while (all.length && now - all[0]! >= HOUR) all.shift();
  if (all.length >= overall) return false;
  if (caller) {
    const l = (hits.get(caller) ?? []).filter((t) => now - t < HOUR);
    if (l.length >= perCaller) { hits.set(caller, l); return false; }
    l.push(now); hits.set(caller, l);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < HOUR)) hits.delete(k);
  }
  all.push(now); return true;
}
/** the message counted at `at` did not arrive: its place is free again a minute after that, not an hour, so that "try again" can be done. A webhook that is away still gets no more tries a minute than an hour allows */
export function feedbackNotSent(caller: string | null, at: number): void {
  for (const l of [all, ...(caller ? [hits.get(caller) ?? []] : [])]) { const i = l.lastIndexOf(at); if (i >= 0) { l.splice(i, 1, at - HOUR + 60_000); l.sort((x, y) => x - y); } }
}

/** plain text: no control characters, no mention syntax, no link that shows another address than its own ([text](url)), bounded; null when it is not usable */
export function cleanFeedback(raw: unknown): Feedback | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number): string => (typeof v === "string" ? v : "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/@/g, "@\u200b").replace(/\](?=\s*\()/g, "]\u200b").replace(/\s+$/g, "").slice(0, max);
  const message = text(r.message, MAX_MESSAGE).trim();
  if (message.length < MIN_MESSAGE) return null;
  const page = text(r.page, 200).replace(/\s+/g, " ");
  const wallet = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(typeof r.wallet === "string" ? r.wallet : "") ? (r.wallet as string) : "";
  const kind = (KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as FeedbackKind) : "other";
  return { message, page, wallet, kind };
}

export function webhookBody(f: Feedback, release: string): { content: string; allowed_mentions: { parse: never[] } } {
  const head = `**devnet feedback (${f.kind})**${f.page ? ` page ${f.page}` : ""}${f.wallet ? ` wallet ${f.wallet.slice(0, 4)}…${f.wallet.slice(-4)}` : ""}${release ? ` build ${release.slice(0, 8)}` : ""}`;
  return { content: `${head}\n${f.message}`.slice(0, 1900), allowed_mentions: { parse: [] } };
}

/** the webhook must be a Discord webhook URL (https only): anything else is treated as off */
export function webhookUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const u = env.LEAN_FEEDBACK_WEBHOOK?.trim();
  return u && /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(u) ? u : null;
}

/** the request body as text, or null when it is larger than `max` bytes: counted while reading, so a chunked body without a content-length cannot get past it */
export async function readCapped(req: { body: ReadableStream<Uint8Array> | null }, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader(); const parts: Uint8Array[] = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) { void reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
  } catch { return ""; } // the client dropped the connection mid-body: not a usable message (the route answers 400)
  return new TextDecoder().decode(Buffer.concat(parts));
}
