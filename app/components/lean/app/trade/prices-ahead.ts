/**
 * The line to the price servers, opened by the first script and not by the page. On a phone that came back the page stood after 3.8 s and the price it may trade on came after 7.1 s: the sockets were made only when the
 * chart had been built, and the servers then answered within half a second. The file the <head> asked for names the pool. It is the page's own line (laneFor) with the same rule: two servers, near each other, not old.
 */
import { PublicKey } from "@solana/web3.js";
import { laneFor } from "@/lib/engine/addons/seat/servers";
import { bootHead } from "@/lib/engine/snapshot";
import { leanDeploymentInline } from "@/lib/engine/config";
import { orderServersOf } from "@/lib/engine/order-servers";
import { orderServersFromEnv } from "@/lib/order-servers-csp";
import { marketInPath } from "../terminal/open-market";

/** by then the page looks itself, or it never will */
export const HANDED_OVER_MS = 30_000;
/** the servers the page will use, in the same order: another list would be another line (deployment.ts). A build that reads its deployment from an address, or its add-ons from a source of their own, knows them later: nothing is opened ahead */
function servers(): string[] | undefined {
  const env = orderServersFromEnv(process.env.NEXT_PUBLIC_LEAN_ORDER_SERVERS), elsewhere = process.env.NEXT_PUBLIC_LEAN_ADDONS?.trim() || process.env.NEXT_PUBLIC_LEAN_ADDONS_URL?.trim(), text = env || elsewhere ? undefined : leanDeploymentInline();
  try { return env ?? (text ? orderServersOf((JSON.parse(text) as { orderServers?: unknown }).orderServers) : undefined); } catch { return undefined; }
}
export async function pricesAhead(): Promise<void> {
  const urls = servers(), asked = bootHead();
  if (!urls || !asked || typeof WebSocket === "undefined") return;
  const head = (await asked)?.head, here = marketInPath(window.location.pathname);
  if (!head?.r || (here && head.k !== here)) return; // gone to another market in between
  let pool: PublicKey; try { pool = new PublicKey(head.r); } catch { return; }
  setTimeout(laneFor(urls).watch(pool, true), HANDED_OVER_MS);
}
