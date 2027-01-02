/**
 * GET /api/live-config -> { url }: where the browser opens the live price stream (lib/live), resolved NOW on the server (LIVE_PRICE_WS_URL, else NEXT_PUBLIC_LIVE_WS_URL).
 * A Lean page does not wait for /api/runtime-config before it hydrates, so the live stream asks for its URL here, once, after the page is up, and never blocks it.
 * "" = no stream: the page shows the chain's price. Changing the env var on the server changes the next page load; no rebuild.
 */
import { resolveServerLiveWsUrl } from "@/lib/price-ws-url";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json({ url: resolveServerLiveWsUrl(process.env) }, { headers: { "Cache-Control": "no-store, max-age=0", "X-Content-Type-Options": "nosniff" } });
}
