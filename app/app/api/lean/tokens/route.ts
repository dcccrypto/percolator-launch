/** GET /api/lean/tokens?q=<text or mint> -> { results } : token search with "can it have a market, and why not". Read only, no wallet. */
import { NextRequest, NextResponse } from "next/server";
import { clusterAllowsFaucet } from "@/app/api/lean/faucet/core";
import { RULES } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  try {
    const results = await searchTokens(q, RULES[clusterAllowsFaucet() ? "devnet" : "mainnet"]);
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error(`[lean-tokens] ${e instanceof Error ? e.message : "search failed"}`);
    return NextResponse.json({ error: "Token search is not answering right now. Try again shortly." }, { status: 503 });
  }
}
