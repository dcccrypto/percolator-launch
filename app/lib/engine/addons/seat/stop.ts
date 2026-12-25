/**
 * A pool that has lost a tenth of its best value of the last 7 days takes no new positions until it has won it back or its owner says go on (percolator-lean docs/pool-stop.md).
 * The price servers do this, not the program. Closing and taking money out always work.
 */
import type { PublicKey } from "@solana/web3.js";

/** what a server says about it. `lostPct`: under the best value, in percent, one decimal */
export interface StopSaid { stopped: boolean; lostPct: number }
export function stopSaid(v: unknown): StopSaid | null {
  const x = v as Partial<StopSaid> | null | undefined;
  return x && typeof x === "object" && typeof x.stopped === "boolean" && typeof x.lostPct === "number" && x.lostPct >= 0 && x.lostPct <= 100 ? { stopped: x.stopped, lostPct: x.lostPct } : null;
}
/** Two of three sign an order, so what two of them do is what counts. The loss: the largest that two of them reach; what one alone says is not believed. */
export function stopOf(said: readonly StopSaid[]): StopSaid | null {
  if (said.length < 2) return null;
  return { stopped: said.filter((s) => s.stopped).length > said.length - 2, lostPct: said.map((s) => s.lostPct).sort((a, b) => b - a)[said.length > 2 ? 1 : 0]! };
}
/** What the owner's wallet shows and signs, letter for letter as the servers check it (orders-server/loss.ts `goOnText`). */
export const goOnText = (g: { pool: PublicKey; /** tenths of a percent */ shown: number; slot: bigint }): string =>
  `Percolator: take new positions in my market again.\n\nPool: ${g.pool.toBase58()}\nIt has lost ${(g.shown / 10).toFixed(1)} % of its best value of the last 7 days.\nFrom now on the loss is counted anew. This moves no money.\nSlot: ${g.slot}`;
/** from this loss on My markets speaks of it, though the market is still open: the size it takes is already going down */
export const STOP_NEAR_PCT = 5;
