/** GET /api/lean/qualifying -> { results } : tokens traded a lot today that can have a market now (the start page of /create). Read only, no wallet, the same for everybody. */
import { NextResponse } from "next/server";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet, isDevnet } from "@/app/api/lean/faucet/core";
import { NOT_HERE, readAdmin, readIds } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { QUALIFY_KEPT, qualifyingTokens } from "@/lib/feeds/tokens";
import { failedName } from "@/lib/feeds/collect";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** the outside services allow few questions, and the price servers read from the same ones: one look in ten minutes, shared by everybody */
const KEEP_MS = 10 * 60_000, RETRY_MS = 60_000, /** a token that could not be checked again stays for so long after it was */ HOLD_MS = 60 * 60_000;
/** when each token that is kept was checked */
let checked = new Map<string, number>();
let kept: { at: number; results: Awaited<ReturnType<typeof qualifyingTokens>> | null; whole: boolean } | null = null;
let looking: Promise<void> | null = null;
const fresh = (mint: string, now: number): boolean => now - (checked.get(mint) ?? -Infinity) < HOLD_MS;

async function handleGet(): Promise<NextResponse> {
  if (!readIds() || !readAdmin() || !clusterAllowsFaucet()) return NextResponse.json({ error: NOT_HERE, off: true }, { status: 503 });
  if (!kept || Date.now() - kept.at > (kept.whole && kept.results?.length ? KEEP_MS : RETRY_MS)) {
    looking ??= (async () => {
      try {
        if (!(await isDevnet(getServerConnection()))) return;
        const got = await qualifyingTokens(RULES.devnet), now = Date.now(), have = new Set(got.map((t) => t.mint));
        // what this look says of a token counts. Only one that it could not check stays as it was, for a while
        const held = got.partial ? (kept?.results ?? []).filter((t) => !have.has(t.mint) && (got.unchecked?.includes(t.mint) ?? true) && fresh(t.mint, now)) : [];
        checked = new Map([...held.map((t) => [t.mint, checked.get(t.mint)!] as const), ...got.map((t) => [t.mint, now] as const)]);
        kept = { at: now, results: [...got, ...held].slice(0, QUALIFY_KEPT), whole: !got.partial };
      } catch (e) {
        console.error(`[lean-qualifying] ${failedName(e)}`);
        const now = Date.now(), left = kept?.results?.filter((t) => fresh(t.mint, now));
        kept = { at: now, results: left?.length || !kept?.results?.length ? left ?? null : null, whole: false };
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
