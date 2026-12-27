/** GET /api/lean/qualifying -> { results } : tokens traded a lot today that can have a market now (the start page of /create). Read only, no wallet, the same for everybody. */
import { NextResponse } from "next/server";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet, isDevnet } from "@/app/api/lean/faucet/core";
import { NOT_HERE, readAdmin, readIds } from "@/lib/feeds/registrar";
import { checkOwners } from "@/lib/feeds/owners";
import { RULES } from "@/lib/feeds/rules";
import { qualifyingTokens } from "@/lib/feeds/tokens";
import { failedName } from "@/lib/feeds/collect";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** the outside services allow few questions, and the price servers read from the same ones: one look in ten minutes, shared by everybody */
const KEEP_MS = 10 * 60_000, RETRY_MS = 60_000;
let kept: { at: number; results: Awaited<ReturnType<typeof qualifyingTokens>> | null; whole: boolean } | null = null;
let looking: Promise<void> | null = null;

async function handleGet(): Promise<NextResponse> {
  if (!readIds() || !readAdmin() || !clusterAllowsFaucet()) return NextResponse.json({ error: NOT_HERE, off: true }, { status: 503 });
  if (!kept || Date.now() - kept.at > (kept.whole && kept.results?.length ? KEEP_MS : RETRY_MS)) {
    looking ??= (async () => {
      try {
        if (!(await isDevnet(getServerConnection()))) return;
        const got = await qualifyingTokens(RULES.devnet, fetch, Date.now(), process.env.LEAN_MAINNET_READ_RPC?.trim() ? (pool) => checkOwners(pool) : undefined);
        // a look that could not check everything does not take tokens away from a fuller one
        kept = { at: Date.now(), results: got.partial && (kept?.results?.length ?? 0) > got.length ? kept!.results : got, whole: !got.partial };
      } catch (e) {
        console.error(`[lean-qualifying] ${failedName(e)}`);
        kept = { at: Date.now(), results: kept?.results ?? null, whole: false };
      } finally { looking = null; }
    })();
    await looking;
  }
  if (!kept?.results) return NextResponse.json({ error: "Not available right now." }, { status: 503, headers: { "Cache-Control": "public, s-maxage=30" } });
  // an empty list, or one that a failed look left short, is asked for again soon
  return NextResponse.json({ results: kept.results }, { headers: { "Cache-Control": kept.whole && kept.results.length ? "public, s-maxage=600, stale-while-revalidate=600" : "public, s-maxage=30" } });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/qualifying", handleGet);
