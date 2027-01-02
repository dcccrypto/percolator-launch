"use client";

/** The wallet's figure and the worth of its stakes, each dollar in one of them, also while a stake is being withdrawn (lib/engine/addons/taken.ts). */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PublicKey } from "@solana/web3.js";
import { LEAN_MARK_POLL_MS } from "@/lib/engine/poll";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { StakeView } from "@/lib/engine/addons/buffer";
import { FRESH_MS, MAY_LAND_MS, leavingNow, onLeaving, owed, purseAndStakes, readTogether, receiptsOf, settle, type Leaving, type ReadAt, type Together } from "@/lib/engine/addons/taken";

const NONE: readonly Leaving[] = [], TOGETHER_MS = 2_000, LONG_MS = 5_000, /** an answer that takes longer is not waited for */ GIVE_UP_MS = 8_000, LONGEST_MS = 300_000;
const inTime = <T,>(p: Promise<T>): Promise<T | null> => new Promise((ok) => { const t = setTimeout(() => ok(null), GIVE_UP_MS); p.then(ok, () => ok(null)).finally(() => clearTimeout(t)); });
/** `readAgain`: asks for the wallet and the stakes anew, and ends when both have answered */
export function usePurseAndStakes(ctx: AddonsContext | null, wallet: PublicKey | null, rows: ReadAt<readonly StakeView[]>, purse: ReadAt<bigint | null | undefined>, readAgain: () => Promise<unknown>) {
  const me = wallet?.toBase58() ?? "", all = useSyncExternalStore(onLeaving, leavingNow, () => NONE), open = all.filter((t) => t.owner === me), receipts = open.length ? receiptsOf(open, rows.value) : [];
  const [got, setGot] = useState<{ last: Together | null; /** draws the page anew, so that the age of `last` is looked at, also after a read that was refused */ n: number }>({ last: null, n: 0 });
  const now = useRef({ ctx, wallet, open, receipts, rows, purse, readAgain, last: got.last }); now.current = { ctx, wallet, open, receipts, rows, purse, readAgain, last: got.last };
  // A timer of its own, and not SWR's: that one starts anew whenever the page is drawn anew, and the live price of a position does that every second. Nothing but another list of receipts starts this one anew
  const id = ctx && wallet && open.length ? `${me} ${receipts.join()}` : null;
  /** the asking for the two reads: one at a time, and each time after twice the pause, because a node that refuses them is not helped by more */ const ask = useRef({ out: false, from: 0, pause: LEAN_MARK_POLL_MS });
  useEffect(() => {
    if (id === null) { Object.assign(ask.current, { from: 0, pause: LEAN_MARK_POLL_MS }); return; }
    let on = true, out = false, timer: ReturnType<typeof setTimeout> | undefined;
    const go = async () => {
      if (out || !on) return; clearTimeout(timer); const c = now.current;
      if (document.visibilityState !== "hidden" && c.ctx && c.wallet) {
        out = true; const t = await inTime(readTogether(c.ctx, c.wallet, c.receipts)); out = false; if (!on) return;
        setGot((g) => ({ last: t ?? g.last, n: g.n + 1 }));
        // the two reads have their own, slow pace; what the withdrawal still needs of them is asked for here
        const at = Date.now(), d = now.current, a = ask.current;
        if (!a.out && at >= a.from && owed(me, d.rows, d.purse, t ?? undefined, at)) { a.out = true; void (async () => d.readAgain())().catch(() => {}).finally(() => { Object.assign(a, { out: false, from: Date.now() + a.pause, pause: Math.min(LONGEST_MS, 2 * a.pause) }); }); }
      }
      const first = Math.max(0, ...now.current.open.map((t) => t.sentAt)); timer = setTimeout(() => void go(), Date.now() - first > MAY_LAND_MS ? LONG_MS : TOGETHER_MS);
    };
    // back from the wallet's app, or from another tab: at once
    const seen = () => { if (document.visibilityState !== "hidden") void go(); }; document.addEventListener("visibilitychange", seen);
    void go(); return () => { on = false; clearTimeout(timer); document.removeEventListener("visibilitychange", seen); };
  }, [id, me]);
  // an answer does not stand for longer than the next ones may take: the money moves on, and the reads beside it would show that
  const together = got.last && Date.now() - got.last.at <= FRESH_MS ? got.last : undefined;
  useEffect(() => { if (open.length) settle(me, rows, purse, together); }); // after every answer: each of the three can be the last one missing
  return purseAndStakes(open, rows, purse, together);
}
