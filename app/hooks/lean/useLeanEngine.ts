"use client";

/**
 * React bindings for the Lean engine adapter. Only used when `getEngineKind() === "lean"`: the rust
 * path never mounts these, and `lib/engine/loader` is the only module that pulls @percolator/lean in.
 */
import { LEAN_MARK_POLL_MS, LEAN_POLL_OPTS, dedupeConnection, invalidateReads } from "@/lib/engine/poll";
import { useFeedOwnKick } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { oldest } from "@/lib/feed/limits";
import type { Surface } from "@/lib/feed/surfaces";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useConnectionCompat } from "@/hooks/useWalletCompat";
import { getEngineKind, leanRpcUrl } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import type { EngineAdapter, EngineInfo, EngineMarket } from "@/lib/engine/types";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";

export function useLeanConnection(): Connection {
  const { connection: shared } = useConnectionCompat();
  return useMemo(() => {
    const u = leanRpcUrl();
    // identical reads of the page's hooks (same markets, same slot, same scan) are one request (poll.ts)
    return dedupeConnection(u ? new Connection(u, { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: rateLimitRetryFetch({ sendsOnce: true }) }) : shared);
  }, [shared]);
}

/** retry delay after the n-th failed adapter load (n from 1): 2 s twice, 3 s, 5 s, then every 10 s */
export const adapterRetryMs = (n: number): number => [2_000, 2_000, 3_000, 5_000][n - 1] ?? 10_000;

export function useLeanAdapter(manifest?: unknown): { adapter: EngineAdapter | null; info: EngineInfo | null; error: string | null; connection: Connection } {
  const connection = useLeanConnection();
  const [state, setState] = useState<{ adapter: EngineAdapter | null; info: EngineInfo | null; error: string | null }>({ adapter: null, info: null, error: null });
  useEffect(() => {
    if (getEngineKind() !== "lean") { setState({ adapter: null, info: null, error: "The Lean engine is not enabled on this build." }); return; }
    let live = true;
    let fails = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A failed load is usually the free RPC's rate limit: keep the error on screen and try again on our own (a later success clears it),
    // instead of leaving the page dead until the user reloads.
    const load = () => createEngineAdapter(connection, manifest)
      .then(async (adapter) => { const info = await adapter.info(); if (live) setState({ adapter, info, error: null }); })
      .catch((e) => {
        if (!live) return;
        setState({ adapter: null, info: null, error: friendlyRpcError(e) });
        timer = setTimeout(load, adapterRetryMs(++fails));
      });
    void load();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [connection, manifest]);
  return { ...state, connection };
}

export interface LeanData {
  markets: EngineMarket[] | undefined;
  tokenBalance: bigint | null | undefined;
  /** when the read of `tokenBalance` began; null = not known */
  balanceReadAt?: () => number | null;
  refresh: () => Promise<void>;
  error: string | null;
  /** the age of the oldest number of these that is over its limit, else null */
  overdue?: (now: number) => number | null;
  /** one of these has had nothing to show for too long: for how long, else null */
  waiting?: (now: number) => number | null;
}
const TICKET_PAGE: Surface = { list: true, account: true };

/** token balance in atoms; only "the token account does not exist yet" is a real 0, any other failure is thrown (the UI keeps showing "…" instead of $0) */
export async function readTokenBalance(connection: Connection, ata: PublicKey): Promise<bigint> {
  try { return BigInt((await connection.getTokenAccountBalance(ata, "confirmed")).value.amount); } catch (e) {
    if (/could not find account|account \w+ not found/i.test(e instanceof Error ? e.message : String(e))) return 0n;
    throw e;
  }
}

export function useLeanData(adapter: EngineAdapter | null, connection: Connection, owner: PublicKey | null, refreshMs = LEAN_MARK_POLL_MS, surface: Surface = TICKET_PAGE, /** the wallet has something in a market, or that is not known */ holds = true): LeanData {
  // Each read keeps its own interval. Only on a page where no amount depends on it (`surface`, lib/feed/surfaces.ts), and only for a wallet with nothing at stake, may a live push feed stretch it.
  const me = owner?.toBase58() ?? null;
  const idle = !owner || !holds; // whoever has money in a pool keeps the interval of their numbers
  // A visitor without a wallet only looks at the list: 30 s. With a wallet connected the marks matter for a trade, so the caller's refreshMs (10 s) applies.
  const listKey = owner ? "wallet" : "visitor";
  const markets = usePolled<EngineMarket[]>(["lean-markets", listKey], adapter ? `lean-markets:${listKey}` : null, () => adapter!.getMarkets(), LEAN_POLL_OPTS, { oldMs: owner ? refreshMs : Math.max(refreshMs, 30_000), maySlow: idle, ticket: surface.list, dataAgeMs: owner ? 0 : VISITOR_FILE_AGE_MS });
  // the wallet's token balance only moves with its own actions (which refresh at once)
  const bal = usePolled<bigint | null>(["lean-balance", me], adapter ? `lean-balance:${me}` : null, async () => {
    if (!owner) return null;
    // a multisig's address (off the curve) has a token account too: for reading what is in it only, what gets built to be signed is as before
    const ata = await adapter!.quoteTokenAccount(owner).catch(async (e: unknown) => { if (PublicKey.isOnCurve(owner.toBytes())) throw e; return getAssociatedTokenAddressSync((await adapter!.info()).quoteMint, owner, true); });
    return readTokenBalance(connection, ata);
  }, LEAN_POLL_OPTS, { oldMs: refreshMs === LEAN_MARK_POLL_MS ? 30_000 : refreshMs, maySlow: idle, ticket: surface.account });
  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), bal.mutate()]); }, [markets, bal]);
  // the wallet's own fill, liquidation or close seen by the indexer (or a feed reset): read the chain for it now. This is a chain read, never the pushed row itself.
  // kick() waits for a read in flight, so events that come faster than a read takes cannot keep the old numbers on screen
  useFeedOwnKick(me, () => { invalidateReads(); markets.kick(); bal.kick(); });
  // a balance that was never read says why; one that is on the screen stays there
  const err = markets.error ?? (bal.data === undefined ? bal.error : null);
  return { markets: markets.data, tokenBalance: bal.data, balanceReadAt: bal.readAt, refresh, error: err ? friendlyRpcError(err) : null, overdue: (t) => oldest(markets.overdue(t), bal.overdue(t)), waiting: (t) => oldest(markets.waiting(t), bal.waiting(t)) };
}
