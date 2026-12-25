/**
 * The markets in the first frame, also with a wallet. A connected wallet's reads are live and go one after the other (five round trips: 2 to 3 s before the first number), although the page file
 * (snapshot.ts) lies in the browser after 0.3 s. So the same list code runs once on that file alone, through a connection of its own that never asks the network, and what comes out is
 * SHOWN until the live list is there. It says nothing about the wallet (seats, positions: unknown), and nothing is sent on it: an order needs the live read of the wallet's seat.
 */
import { Connection } from "@solana/web3.js";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { listIncomplete, readMarketItems, sameRead, visibleItems, type MarketItem } from "./addons/views/read";
import { bootFile, replayFetch, type Snapshot } from "./snapshot";
import { ownReads } from "./poll";

/** a connection that answers from the file and from nothing else */
export function fileConnection(snap: Snapshot): Connection {
  const none = (async () => { throw new Error("not in the page file"); }) as unknown as typeof fetch;
  return ownReads(new Connection("https://page-file.invalid", { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: replayFetch(none, () => snap, () => true) as never }), snap.feeds ?? null);
}
/** a list to look at: it says nothing about the wallet, and nothing can be sent on it */
export const lookOnly = (items: MarketItem[]): MarketItem[] => sameRead(items, items.map(({ seat: _seat, ...it }) => ({ ...it, position: null, walletUnknown: true })));
/** null = there is no file, or it does not hold everything: then the page waits for its own reads, as before */
export async function firstLook(manifest?: unknown): Promise<MarketItem[] | null> {
  try {
    const snap = await bootFile(); if (!snap) return null;
    const conn = fileConnection(snap), add = await createAddonsContext(conn, await createEngineAdapter(conn, manifest), manifest);
    if (!add) return null;
    const items = visibleItems(await readMarketItems(add.ctx, null), null);
    return listIncomplete(items) ? null : lookOnly(items);
  } catch { return null; }
}
/** the same, started when the code arrives and not when the page is drawn: a third of a second earlier */
let started: Promise<MarketItem[] | null> | null = null;
export const startLook = (): Promise<MarketItem[] | null> => (started ??= typeof window === "undefined" ? Promise.resolve(null) : firstLook());
