/**
 * The markets in the first frame, also with a wallet. A connected wallet's reads are live and go one after the other (five round trips: 2 to 3 s before the first number), although the page file
 * (snapshot.ts) lies in the browser after 0.3 s. So the same list code runs once on that file alone, through a connection of its own that never asks the network, and what comes out is
 * SHOWN until the live list is there. It says nothing about the wallet (seats, positions: unknown), and nothing is sent on it: an order needs the live read of the wallet's seat.
 */
import { Connection } from "@solana/web3.js";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { listIncomplete, mapAside, readMarketItems, sameRead, visibleItems, type MarketItem } from "./addons/views/read";
import { bootFile, readsAt, replayFetch, type Snapshot } from "./snapshot";
import { dropReads, ownReads } from "./poll";
import { keepFile } from "./kept";

/** a connection that answers from the file and from nothing else */
export function fileConnection(snap: Snapshot): Connection {
  const none = (async () => { throw new Error("not in the page file"); }) as unknown as typeof fetch;
  return ownReads(new Connection("https://page-file.invalid", { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: replayFetch(none, () => snap, () => true) as never }), snap.feeds ?? null);
}
/** a list to look at: it says nothing about the wallet, and nothing can be sent on it */
const bare = ({ seat: _seat, ...it }: MarketItem): MarketItem => ({ ...it, position: null, walletUnknown: true });
export const lookOnly = (items: MarketItem[], /** this device's time of the reads behind it */ at?: number): MarketItem[] => { const f = (it: MarketItem) => (at === undefined ? bare(it) : { ...bare(it), readAt: at }); return mapAside(sameRead(items, items.map(f)), f); };
export interface Looked { items: MarketItem[]; /** the deployment has token markets (which changes the order and what is listed) */ tokenMarkets: boolean }
/** the market list as one file says it; null = the file does not hold the whole list */
export async function lookAtFile(snap: Snapshot, manifest?: unknown): Promise<Looked | null> {
  let conn: Connection | null = null;
  try {
    conn = fileConnection(snap);
    const add = await createAddonsContext(conn, await createEngineAdapter(conn, manifest), manifest);
    if (!add) return null;
    const items = visibleItems(await readMarketItems(add.ctx, null), null);
    return listIncomplete(items) ? null : { items: lookOnly(items, readsAt(snap)), tokenMarkets: !!add.caps.tokenMarkets };
  } catch { return null; } finally { if (conn) dropReads(conn); }
}
/** null = there is no file, or it does not hold everything: then the page waits for its own reads, as before */
export async function firstLook(manifest?: unknown): Promise<MarketItem[] | null> {
  const snap = await bootFile();
  return snap ? (await lookAtFile(snap, manifest))?.items ?? null : null;
}
/** the same, started when the code arrives and not when the page is drawn: a third of a second earlier */
let started: Promise<Looked & { at: number } | null> | null = null;
export const startLook = (manifest?: unknown): Promise<(Looked & { at: number }) | null> => (started ??= typeof window === "undefined" ? Promise.resolve(null)
  : bootFile().then(async (snap) => {
    const l = snap ? await lookAtFile(snap, manifest) : null;
    if (!l) return null;
    keepFile(snap!, readsAt(snap!)); // it gave a list: this browser keeps it for a load on which nothing answers
    return { ...l, at: readsAt(snap!) };
  }));
/** test seam */
export const __resetLookForTest = (): void => { started = null; };
