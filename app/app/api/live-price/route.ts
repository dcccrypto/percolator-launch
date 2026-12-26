/**
 * GET /api/live-price?m=<mainnet mint> -> { px, pool, dex, ageMs } | { px: null }: one token's price in dollars from the pool where it trades (lib/feeds/page-pool).
 * For the page to SHOW. No order, limit or amount is made from it. The same answer for everybody, kept one second at the edge; LIVE_PAGE_PRICE=off turns it off.
 * RPC: LIVE_POOL_RPC_URL, else LEAN_MAINNET_READ_RPC, and the free public ones behind it. One read a second for all tokens together on each instance.
 */
import { isMint } from "@/lib/feeds/collect";
import { FREE_RPCS, PageReader } from "@/lib/feeds/page-read";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

let reader: PageReader | null = null, readerUrl = "";
function get(): PageReader {
  const url = process.env.LIVE_POOL_RPC_URL?.trim() || process.env.LEAN_MAINNET_READ_RPC?.trim() || "";
  if (!reader || url !== readerUrl) { reader = new PageReader({ rpcUrl: [...new Set([url, ...FREE_RPCS].filter(Boolean))] }); readerUrl = url; }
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
