"use client";

/** The launches of a wallet that hold its insurance stake and are not open: what this browser noted, and the stakes in locks of markets that were never opened, also from another browser. */
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import { useBuffers } from "@/components/lean/addons/BufferPanel";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { browserLaunchStore } from "@/lib/engine/addons/launcher/store";
import { unfinishedHere } from "@/lib/engine/addons/token-launch";

export interface UnfinishedMarket { market: string; /** the token, where this browser began the launch */ symbol: string | null; mint: string | null; ended: boolean; /** its stake is in the lock: the stake's own row says how it is finished */ locked: boolean }
/** `waiting`: not read yet; `unread`: could not be read in full, so a list that is empty says nothing */
export function useUnfinishedLaunches(ctx: AddonsContext | null, wallet: PublicKey | null): { list: UnfinishedMarket[]; waiting: boolean; unread: boolean } {
  const can = !!ctx?.dep?.launcher && !!wallet, stakes = useBuffers(can ? ctx : null, wallet);
  const notes = useSWR(can ? ["unfinished-here", wallet!.toBase58()] : null, () => unfinishedHere({ ctx: ctx!, store: browserLaunchStore(), creator: wallet! }), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
  const noted = (notes.data ?? []).filter((x) => x.state.market && x.state.buffered && !x.state.taken), held = (stakes.data?.rows ?? []).filter((s) => s.lock && s.unopened);
  const list = [...new Set([...noted.map((x) => x.state.market!.toBase58()), ...held.map((s) => s.pool.market.toBase58())])].map((market) => {
    const note = noted.find((x) => x.state.market!.toBase58() === market), row = held.find((s) => s.pool.market.toBase58() === market);
    return { market, symbol: note?.launch.symbol ?? null, mint: note?.launch.mint ?? null, ended: !!row && (row.lock!.at === "free" || row.lock!.ends === "settle"), locked: !!row };
  });
  return { list, waiting: can && ((!stakes.data && !stakes.error) || (!notes.data && !notes.error)), unread: can && ((!stakes.data && !!stakes.error) || !!stakes.data?.unread || (!notes.data && !!notes.error)) };
}
