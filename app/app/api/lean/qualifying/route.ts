/** GET /api/lean/qualifying -> { results } : tokens traded a lot today that can have a market now (the start page of /create). Read only, no wallet, the same for everybody. */
import { NextResponse } from "next/server";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet, isDevnet } from "@/app/api/lean/faucet/core";
import { NOT_HERE, readAdmin, readIds } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { qualifyingTokens } from "@/lib/feeds/tokens";
import { failedName } from "@/lib/feeds/collect";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** the outside services allow few questions, and the price servers read from the same ones: one look in ten minutes, shared by everybody */
const KEEP_MS = 10 * 60_000, RETRY_MS = 60_000;
let kept: { at: number; results: Awaited<ReturnType<typeof qualifyingTokens>> | null } | null = null;
let looking: Promise<void> | null = null;

export async function GET(): Promise<NextResponse> {
  if (!readIds() || !readAdmin() || !clusterAllowsFaucet()) return NextResponse.json({ error: NOT_HERE, off: true }, { status: 503 });
  if (!kept || Date.now() - kept.at > (kept.results?.length ? KEEP_MS : RETRY_MS)) {
    looking ??= (async () => {
      try {
        if (!(await isDevnet(getServerConnection()))) return;
        kept = { at: Date.now(), results: await qualifyingTokens(RULES.devnet) };
      } catch (e) {
        console.error(`[lean-qualifying] ${failedName(e)}`);
        kept = { at: Date.now(), results: kept?.results ?? null };
      } finally { looking = null; }
    })();
    await looking;
  }
  if (!kept?.results) return NextResponse.json({ error: "Not available right now." }, { status: 503, headers: { "Cache-Control": "public, s-maxage=30" } });
  return NextResponse.json({ results: kept.results }, { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=600" } });
}
