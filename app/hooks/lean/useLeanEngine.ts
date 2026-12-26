"use client";

/**
 * React bindings for the Lean engine adapter. Only used when `getEngineKind() === "lean"`: the rust
 * path never mounts these, and `lib/engine/loader` is the only module that pulls @percolator/lean in.
 */
import { LEAN_MARK_POLL_MS, LEAN_POLL_OPTS, LEAN_SLOW_POLL_OPTS, dedupeConnection, invalidateDeduped, invalidateReads } from "@/lib/engine/poll";
import { useFeedMarkKick, useFeedOwnKick } from "@/hooks/lean/useFeed";
import { usePolled } from "@/hooks/lean/usePolled";
import { oldest } from "@/lib/feed/limits";
import type { Surface } from "@/lib/feed/surfaces";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useConnectionCompat, useWalletCompat } from "@/hooks/useWalletCompat";
import { getEngineKind, leanRpcUrl } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import {
  closeAccountFlow, closeFlow, depositFlow, withdrawFlow,
  type FlowDeps,
} from "@/lib/engine/flows";
import type { EngineAccount, EngineAdapter, EngineInfo, EngineMarket } from "@/lib/engine/types";
import { errorCodeOf } from "@/lib/engine/send";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { usePress } from "./usePress";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";
import { outcomeOf, type Settle } from "./useTypedAmount";
import { notePress } from "@/lib/obs/report/client";
import { txFailure } from "@/lib/obs/report/press";

export function useLeanConnection(): Connection {
  const { connection: shared } = useConnectionCompat();
  return useMemo(() => {
    const u = leanRpcUrl();
    // identical reads of the page's hooks (same markets, same slot, same scan) are one request (poll.ts)
    return dedupeConnection(u ? new Connection(u, { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: rateLimitRetryFetch({ sendsOnce: true }) }) : shared);
  }, [shared]);
}

const isEngineAccount = (x: unknown): x is EngineAccount => !!x && typeof x === "object" && "address" in x && Array.isArray((x as { positions?: unknown }).positions);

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
  account: EngineAccount | null | undefined;
  tokenBalance: bigint | null | undefined;
  refresh: () => Promise<void>;
  /** show an account the flow itself just read from the chain (after a confirmed send), without waiting for the full refresh */
  seedAccount: (a: EngineAccount) => void;
  error: string | null;
  /** nothing of the wallet moves with a price: no position and no margin in use (false while that is not known). Only then may reads be stretched */
  idle?: boolean;
  /** the age of the oldest number of these that is over its limit, else null */
  overdue?: (now: number) => number | null;
  /** one of these has had nothing to show for too long: for how long, else null */
  waiting?: (now: number) => number | null;
}
/** a visitor has nothing at stake; an account that has not been read yet might */
export const isIdle = (owner: PublicKey | null, a: EngineAccount | null | undefined): boolean => !owner || a === null || (!!a && a.positions.length === 0 && a.lockedMargin === 0n && !a.totalInitialMargin);
const TICKET_PAGE: Surface = { list: true, account: true };

/** token balance in atoms; only "the token account does not exist yet" is a real 0, any other failure is thrown (the UI keeps showing "…" instead of $0) */
export async function readTokenBalance(connection: Connection, ata: PublicKey): Promise<bigint> {
  try { return BigInt((await connection.getTokenAccountBalance(ata, "confirmed")).value.amount); } catch (e) {
    if (/could not find account|account \w+ not found/i.test(e instanceof Error ? e.message : String(e))) return 0n;
    throw e;
  }
}

export function useLeanData(adapter: EngineAdapter | null, connection: Connection, owner: PublicKey | null, refreshMs = LEAN_MARK_POLL_MS, surface: Surface = TICKET_PAGE): LeanData {
  // Each read keeps its own interval. Only on a page where no amount depends on it (`surface`, lib/feed/surfaces.ts), and only for a wallet with nothing at stake, may a live push feed stretch it.
  const me = owner?.toBase58() ?? null;
  const [idleNow, setIdleNow] = useState(!owner);
  const account = usePolled<EngineAccount | null>(["lean-account", me], adapter ? `lean-account:${me}` : null, () => (owner ? adapter!.findAccount(owner) : null), LEAN_POLL_OPTS, { oldMs: refreshMs, maySlow: idleNow, ticket: surface.account });
  const idle = isIdle(owner, account.data);
  if (idle !== idleNow) setIdleNow(idle); // the account decides its own interval: known one render later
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
  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), account.mutate(), bal.mutate()]); }, [markets, account, bal]);
  // the wallet's own fill, liquidation or close seen by the indexer (or a feed reset): read the chain for it now. This is a chain read, never the pushed row itself.
  // kick() waits for a read in flight, so events that come faster than a read takes cannot keep the old numbers on screen
  useFeedOwnKick(me, () => { invalidateReads(); markets.kick(); account.kick(); bal.kick(); });
  // equity, PnL, health and the liquidation price move with the mark of a market the wallet holds
  useFeedMarkKick(account.data?.positions.flatMap((p) => (p.marketAddress ? [p.marketAddress] : [])) ?? [], () => { invalidateDeduped(); account.kick(); });
  // the account a confirmed open/close/withdraw read back from the chain is shown at once; the refresh that follows revalidates everything, as before
  const accountPut = account.put;
  // shown only under its own owner, judged by the wallet connected NOW (a wallet switched while the send confirmed must not be shown the old wallet's account; council r2 F1)
  const ownerRef = useRef(owner); ownerRef.current = owner;
  const seedAccount = useCallback((a: EngineAccount) => { if (ownerRef.current && a.owner.equals(ownerRef.current)) accountPut(a); }, [accountPut]);
  // a balance that was never read says why; one that is on the screen stays there
  const err = markets.error ?? account.error ?? (bal.data === undefined ? bal.error : null);
  return { markets: markets.data, account: account.data, tokenBalance: bal.data, refresh, seedAccount, error: err ? friendlyRpcError(err) : null, idle, overdue: (t) => oldest(markets.overdue(t), account.overdue(t), bal.overdue(t)), waiting: (t) => oldest(markets.waiting(t), account.waiting(t), bal.waiting(t)) };
}

/** `settle` hears how the action ended, before the buttons are free again: it decides what happens to the typed amount (useTypedAmount). */
export interface LeanActions {
  busy: string | null;
  status: string | null;
  error: string | null;
  deposit: (amount: bigint, settle?: Settle) => Promise<void>;
  withdraw: (amount?: bigint, settle?: Settle) => Promise<void>;
  close: (marketId: string, /** the position on the screen, signed: the press is bound to it */ shown?: bigint) => Promise<void>;
  closeAccount: () => Promise<void>;
}

/** what the page says after each action */
const DONE: Record<string, string> = { deposit: "Deposited", withdraw: "Withdrawn", close: "Position closed", "close account": "Account closed" };

export function useLeanActions(adapter: EngineAdapter | null, connection: Connection, refresh: () => Promise<void>, seedAccount?: (a: EngineAccount) => void): LeanActions {
  const wallet = useWalletCompat();
  const me = wallet.publicKey?.toBase58(), [busy, setBusy] = useOfWallet<string | null>(me, null), [status, setStatus] = useOfWallet<string | null>(me, null), [error, setError] = useOfWallet<string | null>(me, null), inflight = useOnePress(me);
  // every press is bound to the wallet and the page on screen at the click (lib/engine/press.ts)
  const press = usePress(wallet.publicKey?.toBase58() ?? null);
  const run = useCallback(async (name: string, fn: (d: FlowDeps) => Promise<unknown>, settle?: Settle, shown?: bigint): Promise<void> => {
    const p = press(shown, shown !== undefined);
    if (inflight.out()) { settle?.("failed"); return; }
    if (!adapter || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.take(); setBusy(name); setError(null); setStatus(null); // the last action's words never show under the next one
    try {
      const d = p.deps(wallet, wallet.publicKey);
      const out = await fn({ adapter, connection, wallet: d.wallet, press: p, onStatus: setStatus });
      // close / withdraw end by reading the account back from the chain (their own check that the send landed): show that read now, not after the full refresh below
      const seen = (out as { account?: unknown } | null | undefined)?.account;
      if (seen && seedAccount && isEngineAccount(seen)) seedAccount(seen); // (seedAccount shows it only under its own owner)
      setStatus(DONE[name] ?? `${name}: done`);
      settle?.("landed");
    } catch (e) {
      const code = errorCodeOf(e);
      setError(friendlyRpcError(e));
      if (code !== null) setStatus(`${name}: refused (${adapter.describeError(code)})`);
      const x = txFailure(e); if (x) notePress({ ...x, action: name, msg: friendlyRpcError(e) });
      settle?.(outcomeOf(e));
    } finally { inflight.free(); setBusy(null); await refresh().catch(() => {}); }
  }, [adapter, connection, wallet, refresh, seedAccount, press, inflight, setBusy, setStatus, setError]);

  return {
    busy, status, error,
    deposit: (amount, settle) => run("deposit", (d) => depositFlow(d, amount), settle),
    withdraw: (amount, settle) => run("withdraw", (d) => withdrawFlow(d, amount), settle),
    close: (marketId, shown) => run("close", (d) => closeFlow(d, { marketId }), undefined, shown),
    closeAccount: () => run("close account", (d) => closeAccountFlow(d)),
  };
}
