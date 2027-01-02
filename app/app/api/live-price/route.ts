/**
 * GET /api/live-price?m=<mainnet mint> -> { px, pool, dex, ageMs } | { px: null }: one token's price in dollars from the pool where it trades (lib/feeds/page-pool).
 * For the page to SHOW. No order, limit or amount is made from it. The same answer for everybody, kept one second at the edge; LIVE_PAGE_PRICE=off turns it off.
 * Only a token with a market (a price feed) is read, whatever is asked (lib/feeds/market-mints.ts).
 * RPC: LIVE_POOL_RPC_URL, else LEAN_MAINNET_READ_RPC, and the free public ones behind it. One read a second for all tokens together on each instance.
 */
import { isMint } from "@/lib/feeds/collect";
import { feedListJson } from "@/lib/feeds/list-json";
import { MarketMints, mintsOfFeedList } from "@/lib/feeds/market-mints";
import { FREE_RPCS, PageReader } from "@/lib/feeds/page-read";
import { readIds } from "@/lib/feeds/registrar";
import { getServerConnection } from "@/lib/server-rpc";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const markets = new MarketMints(async () => { const ids = readIds(); return ids ? mintsOfFeedList(await feedListJson(getServerConnection(), ids)) : null; });
let reader: PageReader | null = null, readerUrl = "";
function get(): PageReader {
  const url = process.env.LIVE_POOL_RPC_URL?.trim() || process.env.LEAN_MAINNET_READ_RPC?.trim() || "";
  if (!reader || url !== readerUrl) { reader = new PageReader({ rpcUrl: [...new Set([url, ...FREE_RPCS].filter(Boolean))], listed: (m) => markets.listed(m) }); readerUrl = url; }
  return reader;
}

const answer = (body: unknown, keep: number, status = 200): Response =>
  Response.json(body, { status, headers: { "Cache-Control": keep ? `public, max-age=0, s-maxage=${keep}` : "no-store", "X-Content-Type-Options": "nosniff" } });

export async function GET(req: Request): Promise<Response> {
  if (process.env.LIVE_PAGE_PRICE?.trim() === "off") return answer({ px: null, off: true }, 60);
  const mint = new URL(req.url).searchParams.get("m");
  if (!isMint(mint)) return answer({ error: "a token mint address is required" }, 0, 400);
  try {
    return answer((await get().price(mint)) ?? { px: null }, 1);
  } catch {
    // the error may name the RPC address, which may carry a key
    return answer({ px: null }, 1);
  }
}
