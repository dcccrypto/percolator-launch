/**
 * The name of one market for the title of its page, on the server: a link to a market that is shared must say which market it is. The name comes from the last good page file, which every
 * instance finds at once (kept-server.ts). A market launched a moment ago is not in it yet, and its creator is about to post the link: the site itself is asked for that one, and the answer
 * is held for a short time only, so the page (which is kept as long as its shortest read) is soon made again with the name.
 */
import { SITE_URL } from "@/lib/seo";
import { keptKey, readKept } from "./kept-server";
import { NOT_LISTED, type HeadFile, type MarketHead } from "./snapshot";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/**
 * the page file's name without the letters that tell two markets of one token apart. Anybody can name a token: what would turn a line round or break it is taken out, and a market that the
 * site does not list (a copy of a known token, for one) gets no name in a title at all: the title could not say that it is not listed
 */
export const titleName = (h: MarketHead | undefined | null): string | null => (typeof h?.n === "string" && h.q !== NOT_LISTED ? h.n.split(" · ")[0]!.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 24) || null : null);
const ASK_MS = 3_000, SOON_S = 20;

export async function marketTitleName(market: string): Promise<string | null> {
  if (!ADDRESS.test(market)) return null;
  const kept = await readKept(keptKey("")), known = titleName(kept?.heads?.[market] ?? kept?.more?.[market]);
  if (known) return known;
  try {
    const r = await fetch(`${SITE_URL}/api/lean/snapshot?head=${market}`, { next: { revalidate: SOON_S }, signal: AbortSignal.timeout(ASK_MS) } as RequestInit);
    const head = r.ok ? ((await r.json()) as HeadFile).head : undefined;
    return head?.k === market ? titleName(head) : null;
  } catch { return null; }
}
