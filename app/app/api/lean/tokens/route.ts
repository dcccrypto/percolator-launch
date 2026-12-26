/** GET /api/lean/tokens?q=<text or mint> -> { results } : token search with "can it have a market, and why not". Read only, no wallet. Off like the feed list. */
import { NextRequest, NextResponse } from "next/server";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet, clusterSeenOnce, NO_NETWORK } from "@/app/api/lean/faucet/core";
import { NOT_HERE, readAdmin, readIds } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";
import { failedName } from "@/lib/feeds/collect";
import { getClientIp } from "@/lib/get-client-ip";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";

async function handleGet(req: NextRequest): Promise<NextResponse> {
  if (!readIds() || !readAdmin() || !clusterAllowsFaucet()) return NextResponse.json({ error: NOT_HERE, off: true }, { status: 503 });
  const q = req.nextUrl.searchParams.get("q") ?? "";
  try {
    const seen = await clusterSeenOnce(getServerConnection()); // one question for everybody who types
    if (seen !== "devnet") return NextResponse.json({ error: seen === "other" ? NOT_HERE : NO_NETWORK }, { status: 503 });
    const results = await searchTokens(q, RULES.devnet, fetch, Date.now(), getClientIp(req));
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    // names only: a fetch error message can quote a request header
    console.error(`[lean-tokens] search failed: ${failedName(e)}`);
    return NextResponse.json({ error: "Token search is not answering right now. Try again shortly." }, { status: 503 });
  }
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/tokens", handleGet);
