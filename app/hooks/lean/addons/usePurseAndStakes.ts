"use client";

/** The wallet's figure and the worth of its stakes, each dollar in one of them, also while a stake is being withdrawn (lib/engine/addons/taken.ts). */
import { useEffect, useRef, useSyncExternalStore } from "react";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { StakeView } from "@/lib/engine/addons/buffer";
import { MAY_LAND_MS, leavingNow, onLeaving, purseAndStakes, readTogether, receiptsOf, settle, type Leaving, type ReadAt, type Together } from "@/lib/engine/addons/taken";

const NONE: readonly Leaving[] = [], TOGETHER_MS = 2_000;
export function usePurseAndStakes(ctx: AddonsContext | null, wallet: PublicKey | null, rows: ReadAt<readonly StakeView[]>, purse: ReadAt<bigint | null | undefined>) {
  const me = wallet?.toBase58() ?? "", all = useSyncExternalStore(onLeaving, leavingNow, () => NONE), open = all.filter((t) => t.owner === me), receipts = open.length ? receiptsOf(open, rows.value) : [];
  // a read that is refused leaves the last answer and is asked again at the same pace (SWR would wait longer each time); longer than a press can take, it is asked like everything else
  const last = useRef<Together | null>(null);
  const r = useSWR(ctx && wallet && open.length ? ["purse-and-stakes", me, receipts.join()] : null, () => readTogether(ctx!, wallet!, receipts).then((v) => (last.current = v), () => last.current), { refreshInterval: () => (Date.now() - Math.max(...open.map((t) => t.sentAt)) > MAY_LAND_MS ? LEAN_SLOW_POLL_MS : TOGETHER_MS), dedupingInterval: 0, revalidateOnFocus: false });
  useEffect(() => { if (open.length) settle(me, rows, purse, r.data ?? undefined); }); // after every answer: each of the three can be the last one missing
  return purseAndStakes(open, rows, purse, r.data ?? undefined);
}
