/** GET /api/lean/qualifying -> { results } : tokens traded a lot today that can have a market now (the start page of /create). Read only, no wallet, the same for everybody. */
import { NextResponse } from "next/server";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet, isDevnet } from "@/app/api/lean/faucet/core";
import { NOT_HERE, readAdmin, readIds } from "@/lib/feeds/registrar";
import { checkOwners, OWNERS_MS } from "@/lib/feeds/owners";
import { RULES } from "@/lib/feeds/rules";
import { feedListJson } from "@/lib/feeds/list-json";
import { mintsOfFeedList } from "@/lib/feeds/market-mints";
import { QUALIFY_KEPT, qualifyingTokens } from "@/lib/feeds/tokens";
import { failedName } from "@/lib/feeds/collect";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * the outside services allow few questions, and the price servers read from the same ones: a whole look is kept for ten minutes, one that could not check everything is made again
 * after a minute. A look that went past the first tokens (up to 50 of them) is not followed by another for ten minutes, except while the list is empty because a look failed or could not
 * check everything. Each server keeps its own, shared by everybody it answers
 */
const KEEP_MS = 10 * 60_000, RETRY_MS = 60_000;
/** how long the look waits for the list of price feeds */
const FEEDS_MS = 3_000;
/** a token that later looks could not check stays on the list this long after it was last checked: its price and its "yes" are from then */
const OLD_MS = 3_600_000;
type Row = Awaited<ReturnType<typeof qualifyingTokens>>[number];
/** `at`: the last try. `told`: the last look that answered, 0 = none did */
let kept: { at: number; told: number; rows: { row: Row; checked: number }[]; whole: boolean } | null = null;
const still = () => (kept?.rows ?? []).filter((x) => Date.now() - x.checked <= OLD_MS);
let looking: Promise<void> | null = null, farAt = 0;

/** the tokens that have a price feed; undefined = the list can not be read now */
async function fed(): Promise<Set<string> | undefined> {
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    const mints = mintsOfFeedList(await Promise.race([feedListJson(getServerConnection(), readIds()!), new Promise<null>((ok) => { late = setTimeout(() => ok(null), FEEDS_MS); })]));
    return mints ? new Set(mints) : undefined;
  } catch { return undefined; } finally { clearTimeout(late); }
}

async function handleGet(): Promise<NextResponse> {
  if (!readIds() || !readAdmin() || !clusterAllowsFaucet()) return NextResponse.json({ error: NOT_HERE, off: true }, { status: 503 });
  const bare = !!kept && !kept.whole && !still().length;
  if (!kept || (Date.now() - kept.at > (kept.whole && kept.rows.length ? KEEP_MS : RETRY_MS) && (bare || Date.now() - farAt > KEEP_MS))) {
    looking ??= (async () => {
      try {
        if (!(await isDevnet(getServerConnection()))) return;
        const got = await qualifyingTokens(RULES.devnet, fetch, Date.now(), process.env.LEAN_MAINNET_READ_RPC?.trim() ? (pool, mark) => checkOwners(pool, fetch, Date.now(), OWNERS_MS, mark) : undefined, await fed(), () => { farAt = Date.now(); });
        // what a look found out counts; only the tokens it could not check stay as they were
        const now = Date.now(), open = new Set(got.unchecked ?? []), old = still().filter((x) => open.has(x.row.mint));
        kept = { at: now, told: now, rows: [...got.map((row) => ({ row, checked: now })), ...old].slice(0, QUALIFY_KEPT), whole: !got.partial };
      } catch (e) {
        console.error(`[lean-qualifying] ${failedName(e)}`);
        kept = { at: Date.now(), told: kept?.told ?? 0, rows: still(), whole: false };
      } finally { looking = null; }
    })();
    await looking;
  }
  // no look has answered for an hour: that is not "none"
  if (!kept || Date.now() - kept.told > OLD_MS) return NextResponse.json({ error: "Not available right now." }, { status: 503, headers: { "Cache-Control": "public, s-maxage=30" } });
  // an empty list, or one that a failed look left short, is asked for again soon. `unchecked`: the list may lack tokens that were not checked
  return NextResponse.json({ results: still().map((x) => x.row), ...(kept.whole ? {} : { unchecked: true }) }, { headers: { "Cache-Control": kept.whole && kept.rows.length ? "public, s-maxage=600, stale-while-revalidate=600" : "public, s-maxage=30" } });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/qualifying", handleGet);
