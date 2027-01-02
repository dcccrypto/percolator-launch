/** Server side: what GET /api/lean/feeds answers, also put into the page file (engine/snapshot-build.ts) so that a page knows the token markets in it without asking a second time. */
import type { Connection } from "@solana/web3.js";
import { feedLogComplete, readFeedLog, unreadFeeds, type Ids } from "./feed-log";
import { byName } from "./by-name";
import { view } from "./registrar";
import { isHeld } from "./owners-watch";

/** null: the log was not read to its end yet. A part of the list must not be taken for all of it */
export async function feedListJson(conn: Connection, ids: Ids, mint?: string | null): Promise<Record<string, unknown> | null> {
  const feeds = (await readFeedLog(conn, ids)).filter((f) => !mint || f.event.m === mint);
  if (!feedLogComplete(ids)) return null;
  return { program: ids.program.toBase58(), set: ids.set.toBase58(), feeds: feeds.map((f) => ({ ...view(f.event), createdAt: f.createdAt, ...(isHeld(f.event) ? { held: true } : {}), ...(f.event.p.some(([, at]) => byName(f.event.m, at)) ? { oneOwner: true } : {}) })), unread: unreadFeeds(ids) };
}
