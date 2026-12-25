"use client";

/**
 * React bindings for the Lean engine adapter. Only used when `getEngineKind() === "lean"` (app/lean page): the rust
 * path never mounts these, and `lib/engine/loader` is the only module that pulls @percolator/lean in.
 */
import { LEAN_MARK_POLL_MS, LEAN_POLL_OPTS, LEAN_SLOW_POLL_OPTS, dedupeConnection, invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Connection, PublicKey } from "@solana/web3.js";
import { useConnectionCompat, useWalletCompat } from "@/hooks/useWalletCompat";
import { getEngineKind, leanRpcUrl } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import {
  closeAccountFlow, closeFlow, depositFlow, openFlow, sizeForNotional, vaultDepositFlow, vaultRequestWithdrawFlow, vaultWithdrawFlow, withdrawFlow,
  type FlowDeps,
} from "@/lib/engine/flows";
import type { EngineAccount, EngineAdapter, EngineInfo, EngineMarket, EngineVault, Side } from "@/lib/engine/types";
import { errorCodeOf } from "@/lib/engine/send";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { outcomeOf, type Settle } from "@/hooks/lean/useTypedAmount";

export function useLeanConnection(): Connection {
  const { connection: shared } = useConnectionCompat();
  return useMemo(() => {
    const u = leanRpcUrl();
    // identical reads of the page's hooks (same markets, same slot, same scan) are one request (poll.ts)
    return dedupeConnection(u ? new Connection(u, { commitment: "confirmed", fetch: rateLimitRetryFetch() }) : shared);
  }, [shared]);
}

const isEngineAccount = (x: unknown): x is EngineAccount => !!x && typeof x === "object" && "address" in x && Array.isArray((x as { positions?: unknown }).positions);

/** retry delay after the n-th failed adapter load (n from 1): 3 s, 6 s, 12 s, then every 30 s */
export const adapterRetryMs = (n: number): number => Math.min(3000 * 2 ** (n - 1), 30_000);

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
        setState({ adapter: null, info: null, error: e instanceof Error ? e.message : String(e) });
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
  vault: EngineVault | null | undefined;
  tokenBalance: bigint | null | undefined;
  refresh: () => Promise<void>;
  /** show an account the flow itself just read from the chain (after a confirmed send), without waiting for the full refresh */
  seedAccount: (a: EngineAccount) => void;
  error: string | null;
}

/** token balance in atoms; only "the token account does not exist yet" is a real 0, any other failure is thrown (the UI keeps showing "…" instead of $0) */
export async function readTokenBalance(connection: Connection, ata: PublicKey): Promise<bigint> {
  try { return BigInt((await connection.getTokenAccountBalance(ata, "confirmed")).value.amount); } catch (e) {
    if (/could not find account|account not found/i.test(e instanceof Error ? e.message : String(e))) return 0n;
    throw e;
  }
}

export function useLeanData(adapter: EngineAdapter | null, connection: Connection, owner: PublicKey | null, refreshMs = LEAN_MARK_POLL_MS): LeanData {
  const k = (n: string) => (adapter ? [n, owner?.toBase58() ?? null] : null);
  const opts = { ...LEAN_POLL_OPTS, refreshInterval: refreshMs };
  // A visitor without a wallet only looks at the list: 30 s. With a wallet connected the marks matter for a trade, so the caller's refreshMs (10 s) applies.
  const markets = useSWR(adapter ? ["lean-markets", owner ? "wallet" : "visitor"] : null, () => adapter!.getMarkets(), { ...opts, refreshInterval: owner ? opts.refreshInterval : Math.max(opts.refreshInterval, 30_000) });
  const account = useSWR(k("lean-account"), () => (owner ? adapter!.findAccount(owner) : null), opts);
  const vault = useSWR(k("lean-vault"), () => adapter!.getVault(owner ?? undefined), { ...LEAN_SLOW_POLL_OPTS });
  const bal = useSWR(k("lean-balance"), async () => {
    if (!owner) return null;
    const ata = await adapter!.quoteTokenAccount(owner);
    return readTokenBalance(connection, ata);
  }, { ...opts, refreshInterval: refreshMs === LEAN_MARK_POLL_MS ? 30_000 : refreshMs }); // the wallet's token balance only moves with its own actions (which refresh at once)
  const refresh = useCallback(async () => { invalidateReads(); await Promise.all([markets.mutate(), account.mutate(), vault.mutate(), bal.mutate()]); }, [markets, account, vault, bal]);
  // the account a confirmed open/close/withdraw read back from the chain is shown at once; the refresh that follows revalidates everything, as before
  const accountMutate = account.mutate;
  // shown only under its own owner, judged by the wallet connected NOW (a wallet switched while the send confirmed must not be shown the old wallet's account; council r2 F1)
  const ownerRef = useRef(owner); ownerRef.current = owner;
  const seedAccount = useCallback((a: EngineAccount) => { if (ownerRef.current && a.owner.equals(ownerRef.current)) void accountMutate(a, { revalidate: false }); }, [accountMutate]);
  const err = markets.error ?? account.error ?? vault.error;
  return { markets: markets.data, account: account.data, vault: vault.data, tokenBalance: bal.data, refresh, seedAccount, error: err ? (err instanceof Error ? err.message : String(err)) : null };
}

/** `settle` hears how the action ended, before the buttons are free again: it decides what happens to the typed amount (useTypedAmount). */
export interface LeanActions {
  busy: string | null;
  status: string | null;
  error: string | null;
  deposit: (amount: bigint, settle?: Settle) => Promise<void>;
  withdraw: (amount?: bigint, settle?: Settle) => Promise<void>;
  open: (a: { marketId: string; side: Side; notional: bigint; markPrice: bigint }, settle?: Settle) => Promise<unknown>;
  close: (marketId: string) => Promise<unknown>;
  closeAccount: () => Promise<unknown>;
  vaultDeposit: (amount: bigint, settle?: Settle) => Promise<unknown>;
  vaultRequestWithdraw: () => Promise<unknown>;
  vaultWithdraw: () => Promise<unknown>;
}

export function useLeanActions(adapter: EngineAdapter | null, connection: Connection, refresh: () => Promise<void>, seedAccount?: (a: EngineAccount) => void): LeanActions {
  const wallet = useWalletCompat();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const run = useCallback(async (name: string, fn: (d: FlowDeps) => Promise<unknown>, settle?: Settle): Promise<void> => {
    if (inflight.current) { settle?.("failed"); return; }
    if (!adapter || !wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) { setError("Connect a wallet first."); settle?.("failed"); return; }
    inflight.current = true; setBusy(name); setError(null);
    try {
      const out = await fn({ adapter, connection, wallet: { ...wallet, publicKey: wallet.publicKey }, onStatus: setStatus });
      // open / close / withdraw end by reading the account back from the chain (their own check that the send landed): show that read now, not after the full refresh below
      const seen = (out as { account?: unknown } | null | undefined)?.account;
      if (seen && seedAccount && isEngineAccount(seen)) seedAccount(seen); // (seedAccount shows it only under its own owner)
      setStatus(`${name}: done`);
      settle?.("landed");
    } catch (e) {
      const code = errorCodeOf(e);
      setError(friendlyRpcError(e));
      if (code !== null) setStatus(`${name}: refused (${adapter.describeError(code)})`);
      settle?.(outcomeOf(e));
    } finally { inflight.current = false; setBusy(null); await refresh().catch(() => {}); }
  }, [adapter, connection, wallet, refresh, seedAccount]);

  return {
    busy, status, error,
    deposit: (amount, settle) => run("deposit", (d) => depositFlow(d, amount), settle),
    withdraw: (amount, settle) => run("withdraw", (d) => withdrawFlow(d, amount), settle),
    open: (a, settle) => run("open", (d) => openFlow(d, { marketId: a.marketId, side: a.side, size: sizeForNotional(a.notional, a.markPrice) }), settle),
    close: (marketId) => run("close", (d) => closeFlow(d, { marketId })),
    closeAccount: () => run("close account", (d) => closeAccountFlow(d)),
    vaultDeposit: (amount, settle) => run("LP deposit", (d) => vaultDepositFlow(d, amount), settle),
    vaultRequestWithdraw: () => run("LP withdraw request", (d) => vaultRequestWithdrawFlow(d)),
    vaultWithdraw: () => run("LP withdraw", (d) => vaultWithdrawFlow(d)),
  };
}
