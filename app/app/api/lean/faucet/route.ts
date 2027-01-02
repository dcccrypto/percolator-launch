/**
 * GET  /api/lean/faucet -> { enabled, amount? }   (enabled only with LEAN_FAUCET_KEYPAIR_FILE or LEAN_FAUCET_KEYPAIR on devnet)
 * POST /api/lean/faucet { wallet, mint } -> { signature, amount, usdc, solLamports, solNote? }   (test USDC per wallet, plus a SOL top-up; minted if the key is the mint authority, else transferred; limits: see core.ts)
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerConnection, sendAndConfirmServerTx } from "@/lib/server-rpc";
import { getClientIp } from "@/lib/get-client-ip";
import { claim, faucetEnabled, readFaucetKey, sameOrigin, faucetUnits } from "./core";
import { observed } from "@/lib/obs/report/server";
import { createUpstashRateLimiter } from "@/lib/upstash-rate-limit";

export const dynamic = "force-dynamic";
let warnedNoIp = false;
// this faucet's own limits are counted on chain (core.ts). This one is for the shared store: while it is away, every faucet is closed
const storeLimit = createUpstashRateLimiter({ limit: 60, windowMs: 60_000, prefix: "rl:lean-faucet", closedWhenAway: true });

async function handleGet(): Promise<NextResponse> {
  const key = readFaucetKey();
  const enabled = await faucetEnabled(getServerConnection(), key);
  return NextResponse.json(enabled ? { enabled, units: faucetUnits().toString() } : { enabled }, { headers: { "Cache-Control": "no-store" } });
}

async function handlePost(req: NextRequest): Promise<NextResponse> {
  const key = readFaucetKey();
  if (!key) return NextResponse.json({ error: "faucet is off" }, { status: 503 });
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("host"))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  let body: { wallet?: unknown; mint?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  if (typeof body.wallet !== "string" || typeof body.mint !== "string") return NextResponse.json({ error: "wallet and mint are required" }, { status: 400 });
  const ip = getClientIp(req);
  if (ip === "unknown" && !warnedNoIp) { warnedNoIp = true; console.warn("[lean-faucet] no client address (TRUSTED_PROXY_DEPTH?): the per-address limit is off"); } // "unknown" when no trusted proxy header is present: then there is no per-address limit (never one shared bucket for everybody)
  const open = await storeLimit.check(ip === "unknown" ? body.wallet : ip); // never one shared bucket for everybody
  if (!open.allowed) return NextResponse.json({ error: "The faucet is closed for a moment; try again shortly" }, { status: 429, headers: { "Retry-After": String(open.retryAfterSecs) } });
  const r = await claim(getServerConnection(), key, body.wallet, body.mint, (c, tx, k) => sendAndConfirmServerTx(c, tx, [k]), Date.now(), { durable: true, ip: ip === "unknown" ? null : ip });
  return r.ok ? NextResponse.json({ signature: r.signature, amount: r.amount, usdc: r.usdc, solLamports: r.solLamports, ...(r.solNote ? { solNote: r.solNote } : {}) }) : NextResponse.json({ error: r.error }, { status: r.status });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/faucet", handleGet);
export const POST = observed("/api/lean/faucet", handlePost);
