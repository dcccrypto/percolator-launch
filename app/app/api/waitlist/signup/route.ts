import { NextResponse, after } from "next/server";
import { createHash } from "crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Resend } from "resend";
import { Redis } from "@upstash/redis";
import { Ratelimit } from "@upstash/ratelimit";
import { renderConfirmEmail } from "@/lib/waitlist/email-template";
import { verifyPrivyAuth } from "@/lib/privy-auth";
import { getWaitlistServiceSupabase } from "@/lib/waitlist/supabase";
import { ensureReferralCode } from "@/lib/waitlist/ensureReferralCode";
import { isValidReferralCodeShape } from "@/lib/waitlist/referralCode";
import { getClientIp, hashIp, networkOf } from "@/lib/waitlist/client-ip";
import { verifyTurnstile } from "@/lib/waitlist/turnstile";
import { isDisposableEmail } from "@/lib/waitlist/disposable-domains";
import {
  SOURCE_PENDING,
  confirmUrl,
  mailboxOf,
  normaliseEmail,
} from "@/lib/waitlist/mainnet-list";

export const runtime = "nodejs";

const FROM = "Percolator <waitlist@percolator.trade>";
const REPLY_TO = "contact@percolator.trade";

// ── Limits on the mail ───────────────────────────────────────────────────
// Anybody can type anybody's address, so what bounds the mail to strangers is:
//   • one mail per address: a row is claimed before its mail goes out;
//   • one mail per mailbox in 30 days, "+tags" and Gmail dots ignored;
//   • WAITLIST_EMAIL_HOURLY_CAP (500) and WAITLIST_EMAIL_DAILY_CAP (2000) over
//     all addresses.
// In production no mail goes out while these can not be counted. The sign-up
// itself is stored either way.
interface MailLimits {
  perMailbox: Ratelimit;
  hourly: Ratelimit;
  daily: Ratelimit;
}
let _mailLimits: MailLimits | null = null;

function getMailLimits(): MailLimits | null {
  if (_mailLimits) return _mailLimits;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const redis = new Redis({ url, token });
  const cap = (raw: string | undefined, fallback: number) =>
    Math.max(1, Number(raw ?? fallback) || fallback);
  _mailLimits = {
    perMailbox: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(1, "30 d"),
      prefix: "rl:wl-mailbox",
      analytics: false,
    }),
    hourly: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(cap(process.env.WAITLIST_EMAIL_HOURLY_CAP, 500), "1 h"),
      prefix: "rl:wl-em-global",
      analytics: false,
    }),
    daily: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(cap(process.env.WAITLIST_EMAIL_DAILY_CAP, 2000), "24 h"),
      prefix: "rl:wl-em-day",
      analytics: false,
    }),
  };
  return _mailLimits;
}

/** One slot of a limiter. A limiter that does not answer in time reports success
 *  with reason "timeout"; for mail that counts as no. */
async function takeSlot(limiter: Ratelimit, key: string): Promise<boolean> {
  const r = await limiter.limit(key);
  return r.success && r.reason !== "timeout";
}

/** May any mail go out now? Asked for every sign-up, before the address is looked
 *  at, so the answer says nothing about the address. */
async function mailIsOpen(): Promise<boolean> {
  try {
    const limits = getMailLimits();
    if (!limits) return process.env.NODE_ENV !== "production";
    if (!(await takeSlot(limits.hourly, "global")) || !(await takeSlot(limits.daily, "global"))) {
      console.warn("[waitlist] mail cap reached");
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[waitlist] mail limits unavailable, no mail", err);
    return false;
  }
}

/** sha256 hex of the mailbox, so no address ends up in Redis logs or dashboards. */
function mailboxRateKey(email: string): string {
  return createHash("sha256").update(mailboxOf(email)).digest("hex");
}

// ── Per-IP signup limiter ─────────────────────────────────────────────────
// Caps attempts that passed the person check to N per network per 24h (default 10:
// many phones share one address). When Upstash isn't configured or is down the
// attempt goes through; the mail limits above then hold back the mail.
//
// The Redis key is a SHA-256: never put PII in keys that surface in dashboards.
let _ipLimiter: Ratelimit | null = null;
let _ipLimiterInitialized = false;

function getIpLimiter(): Ratelimit | null {
  if (_ipLimiterInitialized) return _ipLimiter;
  _ipLimiterInitialized = true;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  try {
    const redis = new Redis({ url, token });
    const perIpCap = Math.max(
      1,
      Number(process.env.WAITLIST_IP_DAILY_CAP ?? 10),
    );
    _ipLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(perIpCap, "24 h"),
      prefix: "rl:wl-ip",
      analytics: false,
    });
  } catch {
    _ipLimiter = null;
  }
  return _ipLimiter;
}

function ipRateKey(clientIp: string): string {
  const ip = networkOf(clientIp);
  return createHash("sha256").update(ip).digest("hex");
}

// ── Bot user-agent gate ───────────────────────────────────────────────────
// Cheap pre-filter ahead of the Turnstile siteverify call: scripted clients
// have no business on a human signup form. The wave used Python
// aiohttp/requests/urllib + curl, and a hardcoded Chrome/120 + bare
// "Mozilla/5.0" spoof. Real browsers and wallet in-app browsers
// (Phantom/Backpack/Jupiter) never match these. Chrome/120 is a 2023 build the
// wave hardcoded — tunable off via WAITLIST_ALLOW_CHROME120=1 if it ever
// false-positives on a genuine old client.
const BOT_UA_RE =
  /(python|aiohttp|requests|urllib|httpx|curl|wget|go-http|okhttp|axios|node-fetch|java\/|libwww|scrapy|headless|\bbot\b|spider)/i;
function isBotUserAgent(ua: string | null): boolean {
  if (!ua || ua.trim().length < 12) return true; // missing / stub UA
  if (BOT_UA_RE.test(ua)) return true;
  if (
    process.env.WAITLIST_ALLOW_CHROME120 !== "1" &&
    /Chrome\/120\.0\.0\.0 Safari/.test(ua)
  ) {
    return true;
  }
  return false;
}

/**
 * POST /api/waitlist/signup, two shapes:
 *
 *   { email, referred_by_code? }      put the address on the mainnet list.
 *       → { ok: true, mail: "sent" | "later" }, the same for an address that is
 *         already on the list and one that is not.
 *   { pubkey, signature, message }    somebody who signed up with a wallet before
 *       asks for their place and referral code. Adds nobody.
 *
 * Both carry { turnstile_token, dwell_ms | mounted_at }.
 *
 * Replay protection for the wallet shape: the message must include a timestamp
 * within the last 10 minutes; the server rejects older messages.
 */

const MESSAGE_PREFIX = "Joining the Percolator waitlist at ";
const MAX_MESSAGE_AGE_MS = 10 * 60 * 1000; // 10 min

function isValidSolanaPubkey(s: string): boolean {
  try {
    const bytes = bs58.decode(s);
    return bytes.length === 32;
  } catch {
    return false;
  }
}

function parseTimestampFromMessage(message: string): number | null {
  if (!message.startsWith(MESSAGE_PREFIX)) return null;
  const tail = message.slice(MESSAGE_PREFIX.length);
  // Tail format: <ISO8601 timestamp> | <pubkey>
  const sepIdx = tail.indexOf(" | ");
  if (sepIdx === -1) return null;
  const ts = tail.slice(0, sepIdx);
  const t = Date.parse(ts);
  return Number.isFinite(t) ? t : null;
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const b = (body ?? {}) as Record<string, unknown>;

  // Honeypot — silently accept and drop
  if (typeof b.website === "string" && b.website.length > 0) {
    return NextResponse.json({ ok: true });
  }

  // ── Time-on-page (dwell) check ──────────────────────────────────────────
  // The client captures Date.now() at component mount and sends it as
  // `mounted_at` (ms unix epoch). Real users take seconds to read the
  // form, solve the captcha, enter their email/wallet, and submit; a
  // raw-HTTP bot that POSTs without ever loading the page sends nothing,
  // and a scripted submitter that doesn't bother computing the field
  // sends 0 or a future timestamp. We reject:
  //   • missing / non-numeric value → no JS form interaction occurred
  //   • dwell < 0 (mounted_at in the future) → client-clock attack
  //     or skew that doesn't match real browsers
  //   • dwell < MIN_DWELL_MS → submitted faster than any human can
  //   • dwell > MAX_STALE_MS → 7-day cap closes the mounted_at:0 bypass
  //     (which would otherwise produce a ~54-year "dwell" that passes
  //     the floor); real users with multi-week stale tabs are rare and
  //     they can just refresh
  //
  // A SOPHISTICATED bot that reads our code can spoof mounted_at to
  // bypass this — the check is defence-in-depth, not the load-bearing
  // gate. Pairs with Turnstile (forces a captcha solve) and the
  // per-IP cap (bounds attempt rate) to make each successful bypass
  // expensive.
  //
  // Position is RIGHT AFTER the honeypot and BEFORE the captcha verify
  // because the check is essentially free (one branch, no I/O) — a
  // failed mounted_at saves a Cloudflare siteverify call.
  const MIN_DWELL_MS = 1500;
  const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
  const mountedAt =
    typeof b.mounted_at === "number" && Number.isFinite(b.mounted_at)
      ? b.mounted_at
      : null;
  // `dwell_ms` is the same span measured on the device, for a phone whose clock
  // is not right.
  const dwellMs =
    typeof b.dwell_ms === "number" && Number.isFinite(b.dwell_ms)
      ? b.dwell_ms
      : mountedAt !== null
        ? Date.now() - mountedAt
        : null;
  if (
    dwellMs === null ||
    dwellMs < 0 ||
    dwellMs < MIN_DWELL_MS ||
    dwellMs > MAX_STALE_MS
  ) {
    return NextResponse.json(
      { error: "request rejected — refresh the page and try again" },
      { status: 400 },
    );
  }

  const userAgent = req.headers.get("user-agent")?.slice(0, 200) ?? null;

  // ── Bot user-agent gate ─────────────────────────────────────────────────
  // Reject scripted clients before the (network) Turnstile siteverify — the
  // wave hit this route directly with python/curl + spoofed UAs.
  if (isBotUserAgent(userAgent)) {
    return NextResponse.json({ error: "unsupported client" }, { status: 403 });
  }

  // null when the platform gives no usable address: the sign-up is accepted then.
  const clientIp = getClientIp(req.headers);

  // ── Parse all candidate fields ──────────────────────────────────────────
  const hasEmail = typeof b.email === "string";
  const email = normaliseEmail(b.email);
  const pubkey = typeof b.pubkey === "string" ? b.pubkey : null;
  const signature = typeof b.signature === "string" ? b.signature : null;
  const message = typeof b.message === "string" ? b.message : null;

  if (hasEmail) {
    if (email === null) {
      return NextResponse.json({ error: "invalid email", reason: "email" }, { status: 400 });
    }
    // Throwaway inboxes. The answer does not say which provider it was.
    if (isDisposableEmail(email)) {
      return NextResponse.json(
        {
          error:
            "this email provider isn't accepted — please use a permanent address",
          reason: "provider",
        },
        { status: 400 },
      );
    }
  }

  // One shape or the other, never both: an address sent along with a wallet
  // signature proves nothing about the address.
  const hasWalletPart = pubkey !== null && signature !== null && message !== null;

  if (hasEmail && hasWalletPart) {
    return NextResponse.json(
      {
        error:
          "email and wallet signups are separate paths — submit one or the other, not both",
      },
      { status: 400 },
    );
  }

  if (!hasEmail && !hasWalletPart) {
    return NextResponse.json(
      { error: "provide an email or a wallet signature" },
      { status: 400 },
    );
  }

  // ── Wallet signature verification (moved up from later in the route) ────
  // We need to verify the signature BEFORE we can trust the pubkey for
  // the duplicate-lookup fast path below. Without that, anyone could
  // probe arbitrary pubkeys for membership.
  if (hasWalletPart) {
    if (!isValidSolanaPubkey(pubkey!)) {
      return NextResponse.json({ error: "invalid pubkey" }, { status: 400 });
    }
    const ts = parseTimestampFromMessage(message!);
    if (!ts) {
      return NextResponse.json({ error: "invalid message format" }, { status: 400 });
    }
    if (Math.abs(Date.now() - ts) > MAX_MESSAGE_AGE_MS) {
      return NextResponse.json({ error: "message expired" }, { status: 400 });
    }
    if (!message!.includes(pubkey!)) {
      return NextResponse.json({ error: "message must include pubkey" }, { status: 400 });
    }
    let sigBytes: Uint8Array;
    let pubBytes: Uint8Array;
    try {
      sigBytes = bs58.decode(signature!);
      pubBytes = bs58.decode(pubkey!);
    } catch {
      return NextResponse.json({ error: "decode failed" }, { status: 400 });
    }
    if (sigBytes.length !== 64 || pubBytes.length !== 32) {
      return NextResponse.json({ error: "wrong sig/pubkey length" }, { status: 400 });
    }
    const msgBytes = new TextEncoder().encode(message!);
    const ok = nacl.sign.detached.verify(msgBytes, sigBytes, pubBytes);
    if (!ok) {
      return NextResponse.json({ error: "signature invalid" }, { status: 401 });
    }
  }

  // ── Cloudflare Turnstile gate ───────────────────────────────────────────
  // Positioned ABOVE the sign-in fast-path because a locally-generated
  // ed25519 key + a fresh signed message is free for an attacker to
  // produce — without the gate here, an attacker could fire valid-shape
  // signups at 10k+ rps, each one chewing a Supabase service-role
  // SELECT in the fast-path's existing-row probe. The captcha verify
  // gates that probe behind a Cloudflare challenge (cents per token at
  // captcha-farm rates), reducing the attack to economics. UX cost on
  // a returning honest user is one Turnstile solve per visit, which is
  // mostly invisible on clean browsers anyway.
  //
  // Posture in `lib/waitlist/turnstile.ts`:
  //   • prod + missing TURNSTILE_SECRET = misconfiguration, reject.
  //   • non-prod + missing secret = fail-open (local dev keeps working).
  //   • valid secret + missing/invalid token = always reject.
  const turnstileToken =
    typeof b.turnstile_token === "string" ? b.turnstile_token : null;
  const turnstileVerdict = await verifyTurnstile(turnstileToken, clientIp);
  if (!turnstileVerdict.ok) {
    return NextResponse.json(
      {
        error:
          turnstileVerdict.reason === "missing_token"
            ? "captcha required — refresh and complete the challenge"
            : "captcha verification failed — refresh and try again",
        captcha: turnstileVerdict.reason,
      },
      { status: 400 },
    );
  }

  // ── Per-IP rate limit ───────────────────────────────────────────────────
  // Bounds total signup attempts per source IP, including fast-path
  // lookups. Positioned AFTER the captcha gate so a missing/invalid
  // token short-circuits without consuming the budget — otherwise an
  // attacker could exhaust the per-IP cap with garbage tokens. Fail-
  // open when Upstash isn't configured or when we couldn't extract a
  // client IP at all, so local dev / CI / proxy oddities don't block
  // legitimate traffic.
  if (clientIp !== null) {
    const ipLimiter = getIpLimiter();
    if (ipLimiter) {
      // Wrap the limit() call itself in try/catch so a transient
      // Upstash blip (network error, partial outage) doesn't bubble
      // up as an unhandled 500 to the user. Fail-open matches the
      // posture documented on the limiter init paths at the top of
      // this file — an Upstash outage is operator-visible via the
      // failing health-check, not via blocked signups.
      try {
        const r = await ipLimiter.limit(ipRateKey(clientIp));
        if (!r.success) {
          return NextResponse.json(
            {
              error:
                "too many signups from this network — try again later",
            },
            { status: 429 },
          );
        }
      } catch (err) {
        console.warn(
          "[waitlist-signup] ip rate-limit check failed, falling open",
          err,
        );
      }
    }
  }

  if (email !== null) return addEmail(req, b, email, clientIp);

  // ── Sign-in fast path for existing wallet signups ───────────────────────
  // The signature above proved ownership, so returning this row's code is safe.
  // The captcha + per-IP gates protect the service-role read from being a free
  // probe with generated pubkeys.
  try {
    const service = getWaitlistServiceSupabase();
    const { data: existing, error } = await service
      .from("waitlist")
      .select("id, referral_code, privy_did")
      .eq("pubkey", pubkey)
      .maybeSingle();
    if (error) throw error;
    if (!existing) {
      return NextResponse.json(
        {
          error:
            "This wallet isn't on the list. To be told when mainnet opens, leave your email on percolator.trade.",
          reason: "not_listed",
        },
        { status: 404 },
      );
    }
    // A Privy session that comes along is linked to the row, so the next visit
    // finds it directly.
    const privyAuth = await verifyPrivyAuth(req);
    if (privyAuth.ok && !existing.privy_did) {
      const { error: linkError } = await service
        .from("waitlist")
        .update({ privy_did: privyAuth.userId })
        .eq("id", existing.id)
        .is("privy_did", null);
      // 23505: another request linked this login first. Not needed to answer.
      if (linkError) console.warn("[waitlist-signup] privy_did link failed", linkError.code);
    }
    const referral_code =
      existing.referral_code ?? (await ensureReferralCode(service, existing.id));
    const { data: position } = await service.rpc("waitlist_position", { p_pubkey: pubkey });
    return NextResponse.json({
      ok: true,
      position: typeof position === "number" ? position : null,
      referral_code,
      returning: true,
    });
  } catch (err) {
    console.error("[waitlist-signup] lookup failed", err);
    return NextResponse.json(
      { error: "couldn't check the list right now, try again in a minute" },
      { status: 503 },
    );
  }
}

// ── The mainnet list ───────────────────────────────────────────────────────

/**
 * Store the address and answer. What happens before the answer is the same for an
 * address that is new and one that is known: one insert, which either adds a row
 * or meets the unique index. Whether a mail is due is found out afterwards.
 *
 * The write goes through the service-role client: this route is the only way in
 * (GH#2503).
 */
async function addEmail(
  req: Request,
  b: Record<string, unknown>,
  email: string,
  clientIp: string | null,
): Promise<NextResponse> {
  const row: Record<string, unknown> = {
    email,
    source: SOURCE_PENDING,
    user_agent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
  };
  // The salted hash is enough to spot one source behind many rows.
  if (clientIp) row.ip_hash = hashIp(clientIp, process.env.WAITLIST_IP_SALT);
  // A code somebody brought along counts for the one who sent it. A mistyped one
  // never stops the sign-up.
  const code =
    typeof b.referred_by_code === "string" ? b.referred_by_code.trim().toUpperCase() : "";
  if (isValidReferralCodeShape(code)) row.referred_by_code = code;

  const mail = await mailIsOpen();
  try {
    const service = getWaitlistServiceSupabase();
    if (row.referred_by_code) {
      const { data: tier } = await service.rpc("waitlist_tier_for_referrer", { p_code: code });
      if (typeof tier === "number" && tier >= 0) row.tier = tier;
    }
    const { error } = await service.from("waitlist").insert(row);
    if (error && error.code !== "23505") throw error;
  } catch (err) {
    // The code only: a database error can quote the row.
    console.error("[waitlist] insert failed", (err as { code?: string })?.code ?? "no code");
    return NextResponse.json({ error: "could not be saved, try again" }, { status: 503 });
  }
  if (mail) after(() => mailConfirmLink(email));
  return NextResponse.json({ ok: true, mail: mail ? "sent" : "later" });
}

/**
 * The one mail with the confirm link, for a row that is not confirmed and has not
 * had it. The row is claimed first (`referral_code_emailed_at`, the column that
 * records "this row has had its mail"), so two presses at once send one mail. A
 * mail that Resend did not take gives the claim back: entering the address again
 * sends it.
 */
async function mailConfirmLink(email: string): Promise<void> {
  try {
    const service = getWaitlistServiceSupabase();
    const { data: row, error } = await service
      .from("waitlist")
      .update({ referral_code_emailed_at: new Date().toISOString() })
      .eq("email", email)
      .eq("source", SOURCE_PENDING)
      .is("referral_code_emailed_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw new Error(`claim ${error.code}`);
    if (!row) return;

    const limits = getMailLimits();
    const key = mailboxRateKey(email);
    let failure: string | null = null;
    try {
      if (limits && !(await takeSlot(limits.perMailbox, key))) {
        failure = "mailbox had a mail";
      } else {
        failure = await sendConfirmLink(email, row.id as string);
        if (failure) await limits?.perMailbox.resetUsedTokens(key);
      }
    } catch (err) {
      failure = err instanceof Error ? err.name : "unknown";
    }
    if (failure) {
      console.warn("[waitlist] confirm mail not sent:", failure);
      await service.from("waitlist").update({ referral_code_emailed_at: null }).eq("id", row.id);
    }
  } catch (err) {
    console.error("[waitlist] confirm mail failed", err instanceof Error ? err.message : "unknown");
  }
}

/** Null when Resend took the mail, else why not (never the address). */
async function sendConfirmLink(email: string, rowId: string): Promise<string | null> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return "RESEND_API_KEY missing";
  const { subject, html, text } = renderConfirmEmail(confirmUrl(rowId));
  // Resend reports a refusal in `error`; it does not throw.
  const { error } = await new Resend(apiKey).emails.send({
    from: FROM,
    to: email,
    replyTo: REPLY_TO,
    subject,
    html,
    text,
  });
  return error ? error.name : null;
}
