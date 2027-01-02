/**
 * /enter — the playground's half of the devnet v2 waitlist handoff.
 * Logic + contract: lib/playground-enter.ts. Ops: docs/PLAYGROUND-ACCESS.md.
 */
import { NextResponse, type NextRequest } from "next/server";
import type { Redis } from "@upstash/redis";
import { limitStore } from "@/lib/limit-store";
import { gateEnabled } from "@/lib/playground-access";
import {
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  decideEnter,
  memoryReplayGuard,
  type ReplayGuard,
} from "@/lib/playground-enter";

export const dynamic = "force-dynamic";

const memoryGuard = memoryReplayGuard();
let redis: Redis | null | undefined;

function getRedis(): Redis | null {
  if (redis !== undefined) return redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  try {
    redis = url && token ? limitStore(url, token) : null;
  } catch {
    redis = null;
  }
  return redis;
}

/**
 * Cross-instance single use via Redis SET NX (#3626, crediting #3384 by @Bayyan16).
 * Fails closed while PLAYGROUND_GATE_ENABLED=true if Redis is missing or unavailable
 * so a handoff token cannot be replayed across serverless instances; preserves local
 * memory fallback when the gate is disabled.
 */
const replayGuard: ReplayGuard = async (mac, ttl) => {
  const r = getRedis();
  if (r) {
    try {
      const res = await r.set(`pg:handoff:${mac}`, 1, { nx: true, ex: ttl });
      return res === "OK";
    } catch {
      /* fall through */
    }
  }
  if (gateEnabled()) return false;
  return memoryGuard(mac, ttl);
};

function finish(req: NextRequest, cookie: string | null): NextResponse {
  const res = NextResponse.redirect(new URL(cookie ? "/?signin=1" : "/locked", req.url), { status: 303 });
  if (cookie) res.cookies.set(SESSION_COOKIE, cookie, SESSION_COOKIE_OPTIONS);
  // The token rode in on this request; do not let it leak onward or be cached.
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

async function handle(req: NextRequest, token: string | null, team: string | null, judge: string | null = null) {
  const result = await decideEnter({ token, team, judge }, process.env, replayGuard);
  if (!result.ok) {
    // No token, identifier or reason in logs — only that a refusal happened.
    console.warn("[playground/enter] refused");
    return finish(req, null);
  }
  return finish(req, result.cookie);
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  // "t" is what percolator.trade sends (main lib/playground-access.ts HANDOFF_PARAM).
  // The team and judge codes are POST-only: in a URL a code lands in history, logs and Referer.
  // A GET carrying ?team= or ?judge= is refused outright (no cookie); it does not fall through to
  // another door. The signed handoff token is short-lived and single-use, so it may stay on GET.
  if (q.has("judge") || q.has("team")) {
    console.warn("[playground/enter] refused (access code on GET)");
    return finish(req, null);
  }
  return handle(req, q.get("t") ?? q.get("token") ?? q.get("h"), null);
}

export async function POST(req: NextRequest) {
  let form: FormData | null = null;
  try {
    form = await req.formData();
  } catch {
    form = null;
  }
  const str = (k: string) => {
    const v = form?.get(k);
    return typeof v === "string" ? v : null;
  };
  return handle(req, str("token") ?? str("h"), str("team"), str("judge"));
}
