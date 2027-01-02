"use client";

/** Entry prices of positions this browser did not open itself (another device, an emptied browser): added up once from the seat's own transactions. */
import { useEffect } from "react";
import type { Connection, PublicKey } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { heldOf, lookBack, seatEntry } from "@/lib/engine/addons/seat/entry";
import { tellAll } from "@/lib/engine/addons/seat/live";

/** seat and order number that were looked at already; a look that finds nothing is tried again twice: a node lists a new transaction a little late */
const looked = new Map<string, number>();
const TRIES = 3;

export function useSeatEntries(conn: Connection | undefined, program: PublicKey | undefined, items: readonly MarketItem[] | undefined): void {
  useEffect(() => {
    if (!conn || !program) return;
    for (const { seat } of items ?? []) {
      // a state that is only worked out from a fill is this browser's own: the next read tells whether anything is missing
      if (!seat || seat.ahead || heldOf(seat) === 0n || seatEntry(seat) !== null) continue;
      const id = `${seat.address.toBase58()}/${seat.seat.seq}`, tries = looked.get(id) ?? 0;
      if (tries >= TRIES) continue;
      looked.set(id, TRIES); // while it runs
      void lookBack(conn, program, seat).catch(() => false).then((ok) => { if (ok) tellAll(); else looked.set(id, tries + 1); });
    }
  }, [conn, program, items]);
}
