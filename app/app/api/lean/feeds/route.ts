/**
 * GET  /api/lean/feeds[?mint=] -> { program, set, feeds, unread } from the on-chain feed log (verified against each feed's policy hash), cached 10 s;
 *      `unread` = addresses of feeds that exist and that no memo read so far explains: a market on one of them may be a listed one;
 *      `held` on a feed = its pools can be emptied by one owner or by three (owners-watch.ts): the page takes no new positions on its markets;
 *      503 { incomplete: true } until the log was read to its end once. `off: true` with an empty list without the program and set, and off devnet. It needs
 *      no admin key: without one nothing new can be made, but markets on existing feeds must stay visible to the people in them.
 * POST /api/lean/feeds { mint, quote? } -> created | ready | woken (200), unfunded (402: send `lamports` to `feed`, then ask again), refused (422), limited (429), full (409: the price servers have no place for one more token), unavailable (503).
 *      `quote: true` sends nothing and answers ready | asleep | unfunded with 200. No wallet signature: the server signs, and it takes nothing from the caller but the mint.
 */
import { after, NextRequest, NextResponse } from "next/server";
import { getServerConnection, sendAndConfirmServerTx } from "@/lib/server-rpc";
import { getClientIp } from "@/lib/get-client-ip";
import { clusterAllowsFaucet, clusterSeen, clusterSeenOnce, NO_NETWORK, sameOrigin } from "@/app/api/lean/faucet/core";
import { isMint } from "@/lib/feeds/collect";
import { feedListJson } from "@/lib/feeds/list-json";
import { NOT_HERE, readAdmin, readIds, registerFeed, WARM_ENV, warmFeed, type Deps } from "@/lib/feeds/registrar";
import { placesNow } from "@/lib/feeds/places";
import { checkOwners, OWNERS_NOW_MS } from "@/lib/feeds/owners";
import { watchOwners } from "@/lib/feeds/owners-watch";
import { seenFeeds } from "@/lib/feeds/feed-log";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const fail = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function handleGet(req: NextRequest): Promise<NextResponse> {
  const ids = readIds();
  // switched off here is an answer, not a failure: a 5xx is a console error on every page that asks
  if (!ids || !clusterAllowsFaucet()) return NextResponse.json({ program: "", set: "", feeds: [], off: true }, { headers: { "Cache-Control": "public, max-age=60" } });
  const mint = req.nextUrl.searchParams.get("mint");
  try {
    const conn = getServerConnection(), seen = await clusterSeenOnce(conn); // every page asks for the list: one question about the chain
    if (seen !== "devnet") return fail(503, { error: seen === "other" ? NOT_HERE : NO_NETWORK });
    const list = await feedListJson(conn, ids, mint);
    // a part of the list must not be taken for all of it: the app keeps the last list it had
    if (!list) return fail(503, { error: "The list of price feeds is still loading. Try again shortly.", incomplete: true });
    // who owns the pools of the feeds that run, looked at after the answer: only with a node of our own, the public one does not answer such questions
    if (process.env.LEAN_MAINNET_READ_RPC?.trim()) after(() => watchOwners(seenFeeds(ids).map((f) => f.event)));
    return NextResponse.json(list, { headers: { "Cache-Control": "public, max-age=10" } });
  } catch {
    return fail(503, { error: "The list of price feeds could not be read. Try again shortly." });
  }
}

async function handlePost(req: NextRequest): Promise<NextResponse> {
  const ids = readIds(), admin = readAdmin();
  if (!ids || !admin || !clusterAllowsFaucet()) return fail(503, { error: NOT_HERE });
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("host"))) return fail(403, { error: "forbidden" });
  let mint: unknown, quote = false;
  try { const b = (await req.json()) as { mint?: unknown; quote?: unknown }; mint = b.mint; quote = b.quote === true; } catch { return fail(400, { error: "bad request" }); }
  if (!isMint(mint)) return fail(400, { error: "a token mint address is required" });
  try {
    const conn = getServerConnection(), seen = await clusterSeen(conn); // this one signs: looked at afresh
    if (seen !== "devnet") return fail(503, { error: seen === "other" ? NOT_HERE : NO_NETWORK });
    const ip = getClientIp(req), deps: Deps = { conn, admin, ids, send: (c, tx, s) => sendAndConfirmServerTx(c, tx, s, { skipPreflight: false }), places: () => placesNow(),
      // a check that this request no longer waits for goes on after its answer: the page asks again
      owners: { check: (pool, mark) => { const c = checkOwners(pool, fetch, Date.now(), OWNERS_NOW_MS, mark), done = c.then(() => {}, () => {}); after(() => done); return c; } } };
    // after the answer, so the quote is no slower
    if (process.env[WARM_ENV] === "1") deps.warm = (event) => after(() => warmFeed(deps, event, ip));
    const r = await registerFeed(deps, mint, ip, quote);
    if (r.status === "refused") return fail(422, r);
    if (r.status === "unfunded" && !quote) return fail(402, { ...r });
    if (r.status === "limited") return fail(429, { error: r.error, retryAfterSec: r.retryAfterSec });
    if (r.status === "full") return fail(409, { error: r.error, full: true });
    if (r.status === "unavailable") return fail(503, { error: r.error });
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    // names only: an RPC error message may carry the endpoint's key
    console.error(`[lean-feeds] ${(e as Error)?.name ?? "error"}`);
    return fail(503, { error: "The token could not be checked right now. Try again shortly." });
  }
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/feeds", handleGet);
export const POST = observed("/api/lean/feeds", handlePost);
