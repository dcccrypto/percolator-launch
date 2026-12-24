/**
 * PERC-376: Devnet faucet hook
 * PERC-808: Decoupled from SlabProvider — can run on any page (global placement)
 *
 * Manages a multi-step faucet flow for devnet:
 *   Step 1: SOL from the server faucet wallet (/api/faucet), else the public devnet requestAirdrop (which now answers
 *           410 'faucet closed': the modal then points at faucet.solana.com)
 *   Step 2: Airdrop USDC (via /api/faucet mint endpoint)
 *   Step 3: Account setup + user-chosen starter deposit (order ticket "Start Trading")
 *
 * Goal: wallet connect -> funded and trading with as few steps as possible.
 * Rate limit: 1 claim per wallet per 24h (enforced server-side).
 *
 * PERC-808: Threshold raised to 1,000 USDC so users with small leftover
 * balances still see the welcome modal and get a proper top-up.
 */

"use client";

import { errorText } from "@/lib/error-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { firstTradeMinSolLamports } from "@/lib/first-trade-sol";
import { reportRpcOutcome } from "@/lib/rpc-health";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useWalletCompat, useConnectionCompat } from "@/hooks/useWalletCompat";
import { getConfig } from "@/lib/config";
import { invalidateWalletBalance } from "@/lib/wallet-balance-invalidation";
import { FAUCET_TIMEOUT_COPY, solAirdropFailureCopy } from "@/lib/devnet-faucet-ux";
import { shortRateLimitMessage } from "@/lib/faucet-429";
import { usePortfolio, isOpenPosition } from "@/hooks/usePortfolio";

export type FaucetStep = "idle" | "sol" | "usdc" | "deposit" | "done" | "error";

export interface DevnetFaucetState {
  /** Whether the faucet modal should be shown */
  shouldShow: boolean;
  /** Current step in the flow */
  step: FaucetStep;
  /** Whether any step is in progress */
  loading: boolean;
  /** Error message */
  error: string | null;
  /** SOL balance (human-readable) */
  solBalance: number | null;
  /** USDC balance (human-readable) */
  usdcBalance: number | null;
  /** Whether SOL airdrop completed */
  solDone: boolean;
  /** Whether USDC airdrop completed */
  usdcDone: boolean;
  /** Whether deposit completed */
  depositDone: boolean;
  /** Whether rate-limited */
  rateLimited: boolean;
  /** Next claim time if rate-limited */
  nextClaimAt: string | null;
  /** Dismiss the modal */
  dismiss: () => void;
  /** Airdrop SOL */
  airdropSol: () => Promise<void>;
  /** Airdrop USDC */
  airdropUsdc: () => Promise<void>;
  /** Do all steps in one click */
  fundAll: () => Promise<void>;
  /** Refresh balances */
  refreshBalances: () => Promise<void>;
  /** The SOL balance is still unread BALANCE_UNKNOWN_OPEN_MS after connect (reads throttled or hung). */
  balancesUnknown: boolean;
}

const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";
const USDC_THRESHOLD = 1_000_000_000n; // 1,000 USDC (6 decimals) — PERC-808
/** How long a pending server SOL send holds back a retry: a blockhash expires in about 60-90 s, so by
 *  then the send has landed or never will. */
const SOL_SERVER_PENDING_MS = 120_000;
const DISMISSED_KEY = "percolator:faucet-dismissed";
/** Council ux1209-4038 r2 E: the balance read failed (throttled / exhausted RPC). */
export const BALANCE_READ_FAILED_COPY =
  "Couldn't reach Solana to read your balance just now (network trouble). This window checks again by itself.";
/** RC9: the server answers inside its 22 s route deadline (+ a 3 s status look; maxDuration 30); the client gives up after this. */
export const FAUCET_CLIENT_TIMEOUT_MS = 28_000;
export { FAUCET_TIMEOUT_COPY };

/** fetch with a deadline: aborts the request and rejects with FAUCET_TIMEOUT_COPY (never an endless spinner). */
async function faucetFetch(input: string, init: RequestInit): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FAUCET_CLIENT_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted) throw new Error(FAUCET_TIMEOUT_COPY);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The modal opens on its own only below this wallet USDC balance (a funded wallet is not nagged). */
export const FUND_MODAL_NAG_USDC = 100;
/** RC6 #1: a fresh wallet whose balances are still unknown this long after connect gets the modal anyway ("—" + Check again). */
export const BALANCE_UNKNOWN_OPEN_MS = 5_000;

// v22dev 10a: the browser-side Helius airdrop (PERC-808) is gone. It built `devnet.helius-rpc.com/?api-key=` from
// NEXT_PUBLIC_HELIUS_API_KEY, i.e. a provider key in the browser (the build guard strips that variable, so it was dead
// in builds anyway). SOL comes from /api/faucet (server), then the keyless public devnet faucet below.

export function useDevnetFaucet(): DevnetFaucetState {
  const { publicKey, connected } = useWalletCompat();
  const { connection } = useConnectionCompat();
  const isDevnet =
    (process.env.NEXT_PUBLIC_DEFAULT_NETWORK ?? process.env.NEXT_PUBLIC_SOLANA_NETWORK) === "devnet";

  // PERC-808: Use global config testUsdcMint instead of SlabProvider — works on all pages
  const usdcMintPk = (() => {
    try {
      const cfg = getConfig() as Record<string, unknown>;
      const mint = cfg.testUsdcMint as string | undefined;
      return mint ? new PublicKey(mint) : null;
    } catch {
      return null;
    }
  })();

  const [step, setStep] = useState<FaucetStep>("idle");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null);
  const [solDone, setSolDone] = useState(false);
  const [usdcDone, setUsdcDone] = useState(false);
  // depositDone is intentionally never set to true here — account setup +
  // deposit now happen via the order ticket CTA. This flag exists in the
  // return type for UI consumers that need a unified status interface.
  const [depositDone] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [nextClaimAt, setNextClaimAt] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(true); // default true to avoid flash
  const [checked, setChecked] = useState(false);
  const [balanceWaitedOut, setBalanceWaitedOut] = useState(false);
  // This modal funded the wallet this session. Once the balances pass the thresholds the modal
  // used to vanish on its own: no dismissal was saved (it reopened over the trade page as soon as a
  // deposit took the wallet under 1,000 USDC, offering a claim the 24h gate refuses) and its
  // "Start Trading" step was never seen. It now stays up until the user closes it.
  const [fundedHere, setFundedHere] = useState(false);

  // Lazily construct the fallback airdrop Connection on first use instead of
  // on every render — `useRef(new Connection(...))` evaluates the initializer
  // (and throws away the result) on every single render, not just the first.
  const airdropConnectionRef = useRef<Connection | null>(null);
  const getAirdropConnection = useCallback((): Connection => {
    if (!airdropConnectionRef.current) {
      airdropConnectionRef.current = new Connection(PUBLIC_DEVNET_RPC, "confirmed");
    }
    return airdropConnectionRef.current;
  }, []);

  // Tracks whether the most recent airdropSol/airdropUsdc call failed, set
  // synchronously (unlike `error` state, which is only visible on the NEXT
  // render). fundAll reads this instead of the stale `error` closure.
  const lastOpFailedRef = useRef(false);
  // The SOL step's message: fundAll's USDC step clears the shared error, which erased it.
  const solErrorRef = useRef<string | null>(null);
  // An airdrop this modal just made, not yet visible in a balance read (the RPC can lag the
  // airdrop by a few seconds). Keeps the step done until a read shows the funds, then the step
  // follows the balance again.
  const solAirdropPendingRef = useRef(false);
  // The server's "on its way" (503 pending) reply and when it came: a retry before the SOL lands
  // would get the daily-claim 429 and fall through to a second, public airdrop.
  const solServerPendingRef = useRef<{ msg: string; at: number } | null>(null);
  const usdcAirdropPendingRef = useRef(false);

  // Check if previously dismissed for this wallet
  useEffect(() => {
    if (!publicKey) return;
    const key = `${DISMISSED_KEY}:${publicKey.toBase58()}`;
    const stored = typeof window !== "undefined" ? localStorage.getItem(key) : null;
    if (stored) {
      const ts = parseInt(stored, 10);
      // A stamp from the future (clock was ahead, then corrected) is not a live dismissal.
      const age = Date.now() - ts;
      if (age >= 0 && age < 24 * 60 * 60 * 1000) {
        setDismissed(true);
      } else {
        setDismissed(false);
      }
    } else {
      setDismissed(false);
    }
  }, [publicKey]);

  // The wallet's address, not the PublicKey object: a refreshed wallet list hands back a new
  // object for the same wallet, which is not a wallet change.
  const walletAddress = publicKey?.toBase58() ?? null;
  const walletAddressRef = useRef(walletAddress);
  walletAddressRef.current = walletAddress;

  // Bug #34: reset per-wallet check/balance state when the connected wallet
  // changes. Without this, switching from wallet A (already `checked`) to
  // wallet B left `checked` (and solDone/usdcDone/balances) at wallet A's
  // values — the "Initial balance check after connect" effect below is
  // gated on `!checked`, so wallet B's balances were never (re-)fetched.
  useEffect(() => {
    setChecked(false);
    setBalanceWaitedOut(false);
    setFundedHere(false);
    setSolDone(false);
    setUsdcDone(false);
    solAirdropPendingRef.current = false;
    solServerPendingRef.current = null;
    usdcAirdropPendingRef.current = false;
    setSolBalance(null);
    setUsdcBalance(null);
    // The 24h claim gate is per wallet: the previous wallet's "Rate limited" / next-claim time
    // and its error must not disable or explain this one's claim.
    setRateLimited(false);
    setNextClaimAt(null);
    setError(null);
    setStep("idle");
  }, [walletAddress]);

  const refreshBalances = useCallback(async () => {
    if (!publicKey) return;
    // A read that resolves after the wallet changed belongs to the previous wallet: drop it.
    const forWallet = publicKey.toBase58();
    const stale = () => walletAddressRef.current !== forWallet;
    try {
      const bal = await connection.getBalance(publicKey);
      if (stale()) return;
      setSolBalance(bal / LAMPORTS_PER_SOL);
      // v22dev item 18: enough SOL means the first trade's account rent plus fees, not a flat 0.05 SOL.
      const solThreshold = firstTradeMinSolLamports();
      if (bal >= solThreshold) {
        solAirdropPendingRef.current = false;
        solServerPendingRef.current = null;
        // Council ux1209-4038 r1 #7: SOL arrived (e.g. from the web faucet): the SOL step's failure line is over.
        const solMsg = solErrorRef.current;
        if (solMsg) {
          solErrorRef.current = null;
          setError((e) => (e === solMsg ? null : e));
        }
      }
      setSolDone(bal >= solThreshold || solAirdropPendingRef.current);
      // A read that works again ends the "couldn't read" line below.
      setError((e) => (e === BALANCE_READ_FAILED_COPY ? solErrorRef.current : e));
    } catch (e) {
      // Council ux1209-4038 r2 E / r3 #1: still non-fatal (the modal is not forced open over a possible open position on
      // a hiccup), but no longer silent. The page-wide "Reconnecting to Solana…" bar (lib/rpc-health.ts) is told, so a
      // fresh wallet on a throttled RPC sees a network line even with no modal; inside an open modal the plain line
      // below shows. It never replaces another step's message (e.g. a USDC error).
      if (stale()) return;
      const raw = errorText(e);
      reportRpcOutcome(false, /429|rate.?limit|too many|max usage/i.test(raw) ? -32005 : null);
      setError((cur) => (cur === null || cur === solErrorRef.current || cur === BALANCE_READ_FAILED_COPY ? BALANCE_READ_FAILED_COPY : cur));
    }

    if (usdcMintPk) {
      try {
        const ata = getAssociatedTokenAddressSync(usdcMintPk, publicKey);
        const info = await connection.getTokenAccountBalance(ata);
        if (stale()) return;
        const amount = BigInt(info.value.amount);
        setUsdcBalance(Number(amount) / 1_000_000);
        if (amount >= USDC_THRESHOLD) usdcAirdropPendingRef.current = false;
        setUsdcDone(amount >= USDC_THRESHOLD || usdcAirdropPendingRef.current);
      } catch (e) {
        // Distinguish "no ATA yet" (definitive — this wallet has never
        // received USDC, so 0 is correct) from a transient RPC hiccup.
        // Solana JSON-RPC reports a missing account as "could not find
        // account"; anything else (timeout, 5xx, rate limit) must NOT reset
        // the balance to 0 — that would pop the faucet modal over an
        // already-funded wallet.
        const msg = errorText(e);
        if (stale()) return;
        if (/could not find account/i.test(msg)) {
          setUsdcBalance(0);
          setUsdcDone(usdcAirdropPendingRef.current);
        } else {
          console.warn("[useDevnetFaucet] transient USDC balance fetch error, keeping previous balance:", msg);
        }
      }
    }
  }, [publicKey, connection, usdcMintPk]);

  // Initial balance check after connect
  useEffect(() => {
    if (!connected || !publicKey || !isDevnet || checked) return;
    setChecked(true);
    refreshBalances();
  }, [connected, publicKey, isDevnet, checked, refreshBalances]);

  // "Stale popup" fix: this hook is mounted ONCE at the root layout (see
  // WalletProvider) and lives for the whole wallet session — the initial
  // check above is the only balance read unless the user clicks THIS
  // modal's own airdrop buttons. If the wallet gets funded through any other
  // path while connected (the trade page's DevnetTokenFaucetButton, a
  // second tab, a manual faucet.solana.com airdrop), solBalance/usdcBalance
  // stayed frozen at the connect-time snapshot and the modal could keep
  // telling an already-funded user they still need to fund — mirrors
  // usePortfolio.ts's visibility+interval refresh pattern. Gated on
  // `checked && !dismissed` — no point polling before the first check lands,
  // or once the user has dismissed the modal for this wallet.
  useEffect(() => {
    if (!connected || !publicKey || !isDevnet || !checked || dismissed) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshBalances();
    };
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") refreshBalances();
    }, 15_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    };
  }, [connected, publicKey, isDevnet, checked, dismissed, refreshBalances]);

  // RC6 #1: never wait without an action. The first balance read can 429 or hang on a free RPC; once it has been
  // pending BALANCE_UNKNOWN_OPEN_MS the modal opens with "—" and a Check again button instead of nothing.
  useEffect(() => {
    if (!connected || !publicKey || !isDevnet || !checked || dismissed || solBalance !== null) {
      if (solBalance !== null) setBalanceWaitedOut(false);
      return;
    }
    const t = setTimeout(() => setBalanceWaitedOut(true), BALANCE_UNKNOWN_OPEN_MS);
    return () => clearTimeout(t);
  }, [connected, publicKey, isDevnet, checked, dismissed, solBalance]);
  const balancesUnknown = solBalance === null && balanceWaitedOut;

  // PERC-808: Show when SOL is below a first trade's need (rent + fees, lib/first-trade-sol.ts) OR the wallet is (nearly) out of USDC (no longer gated on userAccount).
  // Council GO1106-UX nit (Trader): "The Fund Your Account modal pops on every trade page and on /portfolio for a
  // wallet that already holds ~495 USDC and has market accounts." It reopened below 1,000 USDC, so any wallet that had
  // deposited part of its 10,000 faucet grant was nagged. It now opens only when the wallet can't fund a trade.
  const wantsFunding =
    isDevnet &&
    connected &&
    !!publicKey &&
    !dismissed &&
    checked &&
    (balancesUnknown ||
      (solBalance !== null &&
        (fundedHere || solBalance * LAMPORTS_PER_SOL < firstTradeMinSolLamports() || (usdcBalance !== null && usdcBalance < FUND_MODAL_NAG_USDC))));

  // R10: the modal must never open over a wallet's open position: it covered the dock Close button and
  // swallowed its clicks (it reopened on every page load while wallet USDC stayed low). The scan is the
  // shared portfolio scan (every market, every program), and only runs once the modal would otherwise show.
  // Not yet read, or failed: unknown, so it stays closed. A new wallet has no position, so it still opens.
  const portfolio = usePortfolio(wantsFunding);
  const [portfolioArmed, setPortfolioArmed] = useState(false);
  useEffect(() => {
    // Runs after usePortfolio's own effect, in the same batch: the first render after `wantsFunding`
    // flips has not started the scan yet and must not read as "no positions".
    setPortfolioArmed(wantsFunding);
  }, [wantsFunding]);
  // With the balances unknown (RC6) the scan is on the same throttled RPC: do not wait for it, but a position it did find still keeps the modal closed.
  const positionsKnown = wantsFunding && portfolioArmed && !portfolio.loading && portfolio.error === null;
  const hasOpenPosition = portfolio.positions.some(isOpenPosition);
  const shouldShow = wantsFunding && (positionsKnown || balancesUnknown) && !hasOpenPosition;

  const dismiss = useCallback(() => {
    setDismissed(true);
    if (publicKey) {
      const key = `${DISMISSED_KEY}:${publicKey.toBase58()}`;
      localStorage.setItem(key, Date.now().toString());
    }
    // PERC-808: Signal faucet completion so auto-deposit can trigger
    if (solDone && usdcDone) {
      markFaucetComplete();
    }
  }, [publicKey, solDone, usdcDone]);

  const airdropSol = useCallback(async () => {
    if (!publicKey) return;
    // A reply for the previous wallet must not mark this one funded or failed (as airdropUsdc), and
    // the fallbacks must not spend another airdrop on a wallet that is no longer connected.
    const forWallet = publicKey.toBase58();
    const stale = () => walletAddressRef.current !== forWallet;
    // A server send still within its window: say so again instead of airdropping a second time.
    // Past it the send has landed (the balance check clears this) or can't any more (blockhash expiry).
    const serverPending = solServerPendingRef.current;
    // age < 0: the clock stepped back since the note was taken, so the window can't be trusted.
    const pendingAge = serverPending ? Date.now() - serverPending.at : 0;
    if (serverPending && pendingAge >= 0 && pendingAge < SOL_SERVER_PENDING_MS) {
      setStep("sol");
      lastOpFailedRef.current = true;
      solErrorRef.current = serverPending.msg;
      setError(serverPending.msg);
      void refreshBalances();
      return;
    }
    solServerPendingRef.current = null;
    setStep("sol");
    setLoading(true);
    setError(null);
    lastOpFailedRef.current = false;
    try {
      // UX WP-10 (FA-1): the server faucet first — it sends from the playground's server wallet
      // when that is configured (the public airdrop below is usually rate-limited).
      let sig: string | null = null;
      let pendingMsg: string | null = null;
      try {
        const resp = await faucetFetch("/api/faucet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: forWallet, type: "sol" }),
        });
        const data = (await resp.json().catch(() => ({}))) as { signature?: string; pending?: boolean; error?: string };
        if (resp.ok && data.signature) sig = data.signature;
        // The server sent the SOL but couldn't confirm it in time (503 `pending`). It counts that as
        // the claim and never re-sends, so the fallbacks below would be a second airdrop, and their
        // failure read "SOL airdrop failed" while this one was landing (as /faucet's sol_pending).
        else if (resp.status === 503 && data.pending === true)
          pendingMsg = data.error ?? "Your test SOL is on its way but not confirmed yet. Check your balance in a minute before trying again.";
      } catch (e) {
        sig = null;
        // The server may have sent it after the client gave up: no second airdrop, say so and re-read the balance.
        if (e instanceof Error && e.message === FAUCET_TIMEOUT_COPY) pendingMsg = FAUCET_TIMEOUT_COPY;
      }
      if (stale()) return;
      if (pendingMsg) {
        // Not done until the balance shows it: refreshBalances marks SOL done once it lands.
        solServerPendingRef.current = { msg: pendingMsg, at: Date.now() };
        lastOpFailedRef.current = true;
        solErrorRef.current = pendingMsg;
        setError(pendingMsg);
        void refreshBalances();
        return;
      }
      // Fallback: Solana devnet faucet
      if (!sig) {
        const fallbackConn = getAirdropConnection();
        let airdropTimer: ReturnType<typeof setTimeout> | undefined;
        sig = await Promise.race([
          fallbackConn.requestAirdrop(publicKey, 2 * LAMPORTS_PER_SOL),
          new Promise<never>((_, rej) => { airdropTimer = setTimeout(() => rej(new Error(FAUCET_TIMEOUT_COPY)), FAUCET_CLIENT_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(airdropTimer));
        let confirmed = false;
        const start = Date.now();
        while (Date.now() - start < 60_000) {
          const { value } = await fallbackConn.getSignatureStatuses([sig]);
          const s = value?.[0];
          if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") {
            if (s.err) throw new Error("SOL airdrop transaction failed");
            confirmed = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 2000));
          if (stale()) return;
        }
        // Not confirmed in a minute: report it rather than showing the step done. If it lands
        // later, refreshBalances marks SOL done from the balance.
        if (!confirmed) throw new Error("SOL airdrop not confirmed");
      }
      if (stale()) return;

      solAirdropPendingRef.current = true;
      setSolDone(true);
      setFundedHere(true);
      await refreshBalances();
    } catch (e) {
      if (stale()) return;
      lastOpFailedRef.current = true;
      // ux-1209 F1: the public faucet answers 410 "closed" to everyone now; never show its raw JSON.
      const msg = solAirdropFailureCopy(e).message;
      solErrorRef.current = msg;
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [publicKey, refreshBalances, getAirdropConnection]);

  const airdropUsdc = useCallback(async () => {
    if (!publicKey) return;
    const forWallet = publicKey.toBase58();
    setStep("usdc");
    setLoading(true);
    setError(null);
    lastOpFailedRef.current = false;
    try {
      const resp = await faucetFetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: forWallet, type: "usdc" }),
      });
      const data = await resp.json();
      // A reply for the previous wallet must not mark this one rate limited or funded (as refreshBalances).
      if (walletAddressRef.current !== forWallet) return;
      // The short per-IP / middleware limit: say so, and don't latch "Rate limited" (lib/faucet-429).
      const shortLimit = shortRateLimitMessage(resp, data);
      if (shortLimit) {
        lastOpFailedRef.current = true;
        setError(shortLimit);
        return;
      }
      if (resp.status === 429) {
        lastOpFailedRef.current = true;
        setRateLimited(true);
        setNextClaimAt(data.nextClaimAt ?? null);
        // GH#1798: distinguish per-wallet DB gate from RPC rate limit
        setError(
          data.rpcRateLimited
            ? "SOL airdrop rate limit reached — try again tomorrow or use faucet.solana.com"
            : "Already claimed in the last 24 hours",
        );
        return;
      }
      if (!resp.ok) {
        throw new Error(data.error ?? "USDC airdrop failed");
      }
      // RC9: the server sent the mint but ran out of time confirming it (202 pending): not "done" yet, and no second claim.
      if (data.pending === true) {
        // RC12: a way forward: look the transfer up by its signature a few times (read-only GET, bounded, spaced for the free RPC).
        const pendingSig = (data as { signature?: string }).signature;
        let mintFailed = false;
        let claimReleased = false;
        if (pendingSig) {
          for (let i = 0; i < 4; i++) {
            await new Promise((r) => setTimeout(r, 5_000));
            if (walletAddressRef.current !== forWallet) return;
            try {
              const chk = await fetch(`/api/faucet?signature=${encodeURIComponent(pendingSig)}`, { signal: AbortSignal.timeout(8_000) });
              const j = (await chk.json().catch(() => ({}))) as { status?: string; released?: boolean };
              if (j.status === "landed") {
                usdcAirdropPendingRef.current = true;
                setUsdcDone(true);
                setFundedHere(true);
                invalidateWalletBalance();
                await refreshBalances();
                return;
              }
              if (j.status === "failed") { mintFailed = true; claimReleased = j.released === true; break; }
            } catch { /* keep looking */ }
          }
        }
        lastOpFailedRef.current = true;
        if (mintFailed) {
          // RC19: "claim again" only when the server says the DB claim was actually released.
          setError(claimReleased
            ? "The mint failed on chain; nothing arrived. You can claim again now."
            : "The mint failed on chain; nothing arrived. We couldn't confirm your daily claim was freed: try claiming again, and if it's refused, try again tomorrow.");
          void refreshBalances();
          return;
        }
        setError(data.error ?? "Your test USDC was sent but is not confirmed yet. Check your balance in a minute before trying again.");
        void refreshBalances();
        return;
      }
      usdcAirdropPendingRef.current = true;
      setUsdcDone(true);
      setFundedHere(true);
      invalidateWalletBalance();
      await refreshBalances();
    } catch (e) {
      lastOpFailedRef.current = true;
      setError(e instanceof Error ? e.message : "USDC airdrop failed");
    } finally {
      setLoading(false);
    }
  }, [publicKey, refreshBalances]);

  const fundAll = useCallback(async () => {
    if (!publicKey) return;
    // Stop at a wallet switch: the steps below would otherwise fund the previous wallet's USDC and
    // set the new wallet's step.
    const forWallet = publicKey.toBase58();
    const stale = () => walletAddressRef.current !== forWallet;
    setError(null);

    // Bug: this used to check `error` (the render-time closure value) after
    // the awaits below — setError calls inside airdropSol/airdropUsdc can't
    // update that closure's binding, so a failed airdrop still flipped step
    // to "done". lastOpFailedRef is set synchronously by each call instead.
    let anyFailed = false;

    let solFailed = false;
    if (!solDone && (solBalance === null || solBalance * LAMPORTS_PER_SOL < firstTradeMinSolLamports())) {
      await airdropSol();
      if (stale()) return;
      if (lastOpFailedRef.current) anyFailed = solFailed = true;
    }

    if (!usdcDone && (usdcBalance === null || usdcBalance < 1000)) {
      await airdropUsdc();
      if (stale()) return;
      if (lastOpFailedRef.current) anyFailed = true;
      // airdropUsdc cleared the shared error and moved step to "usdc". If only SOL failed, put
      // its message back on the SOL step so the modal shows it (and its faucet.solana.com link).
      else if (solFailed) {
        setStep("sol");
        setError(solErrorRef.current);
      }
    }

    if (!anyFailed) {
      setStep("done");
    }
  }, [publicKey, solDone, usdcDone, solBalance, usdcBalance, airdropSol, airdropUsdc]);

  return {
    shouldShow,
    step,
    loading,
    error,
    solBalance,
    usdcBalance,
    solDone,
    usdcDone,
    depositDone,
    rateLimited,
    nextClaimAt,
    dismiss,
    airdropSol,
    airdropUsdc,
    fundAll,
    refreshBalances,
    balancesUnknown,
  };
}

// ────────────────────────────────────────────────────────────────
// PERC-808: Faucet completion signal
// Uses sessionStorage so useAutoDeposit can detect faucet completion
// without needing shared React context across different component trees.
// ────────────────────────────────────────────────────────────────

const FAUCET_COMPLETE_KEY = "percolator:faucet-complete";
const FAUCET_COMPLETE_WINDOW_MS = 30_000; // 30s window for auto-deposit to react

/** Mark faucet as complete (called on dismiss after successful funding). */
export function markFaucetComplete(): void {
  try {
    sessionStorage.setItem(FAUCET_COMPLETE_KEY, Date.now().toString());
  } catch {
    // SSR guard
  }
}

/**
 * Returns true if faucet completed within the last 30 seconds.
 * Used by useAutoDeposit to trigger deposit after faucet modal dismiss.
 */
export function useFaucetComplete(): boolean {
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    const check = () => {
      try {
        const ts = sessionStorage.getItem(FAUCET_COMPLETE_KEY);
        // Bug: this used to only ever call setComplete(true) and never
        // setComplete(false), so it latched forever once the 30s window
        // passed once — contradicting the documented window (GH#1107) and
        // letting the auto-deposit wallet-approval popup fire minutes later.
        // Always resolve to the CURRENT within-window state.
        const withinWindow = !!ts && Date.now() - parseInt(ts, 10) < FAUCET_COMPLETE_WINDOW_MS;
        setComplete(withinWindow);
      } catch {
        // SSR guard / storage unavailable
        setComplete(false);
      }
    };
    check();
    // Re-check periodically in case faucet completes while auto-deposit is mounted
    const interval = setInterval(check, 1000);
    return () => clearInterval(interval);
  }, []);

  return complete;
}
