"use client";

import { isLeanEngine } from "@/lib/engine/config";
import dynamic from "next/dynamic";
import { FC, useCallback, useMemo, useState, useRef, useEffect, useSyncExternalStore } from "react";
import { useToast } from "@/hooks/useToast";
import { useMenuDismiss } from "@/hooks/useMenuDismiss";
import { copyAddress } from "@/lib/copy-address";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { getNetwork } from "@/lib/config";
import { ANDROID_WALLET_LINK } from "@/lib/wallet-adapter-network";
import { WalletReadyState, isIosAndRedirectable } from "@solana/wallet-adapter-base";
import { usePrivyAvailable } from "@/hooks/usePrivySafe";
import { countStep } from "@/lib/obs/steps";
import { useWalletAdapterAvailable } from "@/hooks/useWalletAdapterAvailable";
import { buttonCls } from "@/components/lean/kit/button";
import { menuItemCls } from "@/components/lean/kit/layer";
import { WALLET_BOX, WALLET_MENU } from "./wallet-look";
import { ConnectButtonPlaceholder } from "./ConnectButtonPlaceholder";

// Loaded only where Privy is configured: its account window brings the animation library with it.
const ConnectButtonPrivyInner = dynamic(() => import("./ConnectButtonPrivyInner").then((m) => m.ConnectButtonPrivyInner).catch(() => ConnectButtonPlaceholder));

/**
 * Wallet connect button — backs Privy (primary) or wallet-adapter (fallback).
 *
 * Resolution:
 *   1. Privy  — shown when NEXT_PUBLIC_PRIVY_APP_ID is configured.
 *   2. Wallet-adapter — shown when Privy is absent; any Phantom/Solflare/Backpack
 *      browser extension is auto-detected and connectable without a Privy account.
 *   3. Disabled "Connect" — neither provider is available (read-only build mode).
 */
export const ConnectButton: FC = () => {
  const privyAvailable = usePrivyAvailable();
  const adapterAvailable = useWalletAdapterAvailable();

  if (privyAvailable) {
    return <ConnectButtonPrivyInner />;
  }

  if (adapterAvailable) {
    return <ConnectButtonAdapterGate />;
  }

  // Neither Privy nor wallet-adapter — read-only mode
  return (
    <button
      data-k="wallet"
      disabled
      className={`${buttonCls("plain")} opacity-60`}
      aria-label="Wallet unavailable"
    >
      Connect
    </button>
  );
};

const noopSubscribe = () => () => {};

/** The wallets the fallback picker always offers: connect when present, install link when not. */
const SUPPORTED_WALLETS = [
  { name: "Phantom", installUrl: "https://phantom.com/download" },
  { name: "Solflare", installUrl: "https://solflare.com/download" },
  { name: "Backpack", installUrl: "https://backpack.app/download" },
] as const;

/** the wallets' own "browse" links (their documented universal links): the address of this page, opened inside the wallet */
const OPEN_IN = [
  { name: "Phantom", url: (at: string, from: string) => `https://phantom.app/ul/browse/${encodeURIComponent(at)}?ref=${encodeURIComponent(from)}` },
  { name: "Solflare", url: (at: string, from: string) => `https://solflare.com/ul/v1/browse/${encodeURIComponent(at)}?ref=${encodeURIComponent(from)}` },
] as const;

/**
 * Pages are server-rendered, but which wallets this browser has (and whether a remembered one
 * auto-connects, so the button shows an address) is only known in the browser, and the
 * server pass has no wallet-adapter provider at all. So the server pass and the hydration pass both
 * render an invisible placeholder of the button's size, and the real one takes over right after
 * hydration (useSyncExternalStore: server snapshot false, client snapshot true, no mismatch).
 */
const ConnectButtonAdapterGate: FC = () => {
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!hydrated) return <ConnectButtonPlaceholder />;
  return <ConnectButtonAdapterInner />;
};

/**
 * Wallet-adapter backed connect button (no Privy).
 * Detects installed Wallet Standard extensions (Phantom, Solflare, Backpack, etc.)
 * and presents a minimal selection dropdown, with install links for the supported
 * wallets this browser does not have.
 */
const ConnectButtonAdapterInner: FC = () => {
  const { wallets, wallet, select, connect, disconnect, connected, publicKey, connecting } =
    useWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const { toast } = useToast();
  const setConnectError = useCallback((m: string | null) => {
    if (m) toast(m, "error");
  }, [toast]);
  const menuRef = useRef<HTMLDivElement>(null);

  const displayAddress = useMemo(() => {
    if (!publicKey) return "";
    const addr = publicKey.toBase58();
    return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
  }, [publicKey]);

  // Wallets that are installed or loadable in the current browser
  const readyWallets = useMemo(
    () =>
      wallets.filter(
        (w) =>
          w.adapter.name !== ANDROID_WALLET_LINK &&
          (w.readyState === WalletReadyState.Installed ||
          w.readyState === WalletReadyState.Loadable),
      ),
    [wallets],
  );

  const phone = menuOpen && typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)")?.matches;

  // Close menu on outside click or Escape
  useMenuDismiss(menuOpen, setMenuOpen, menuRef);

  const handleConnect = useCallback(
    async (walletName: string) => {
      // Type-cast: WalletName is a branded string; we know the value is valid.
      select(walletName as Parameters<typeof select>[0]);
      // connect() is async; wallet-adapter triggers it after select settles
      setMenuOpen(false);
      // Small tick to let select() propagate before connect()
      await Promise.resolve();
      try {
        setConnectError(null);
        await connect();
      } catch (e) {
        // UX WP-10 (CN-1): never swallowed. A cancel is quiet; anything else gets one plain line.
        setConnectError(connectErrorLine(e, walletName));
      }
    },
    [select, connect, setConnectError],
  );

  if (connecting) {
    return (
      <button
        data-k="wallet"
        disabled
        className={`${buttonCls("plain")} opacity-70`}
      >
        Connecting…
      </button>
    );
  }

  if (connected && publicKey) {
    return (
      <div className="relative" ref={menuRef}>
        <button
          onClick={() => setMenuOpen((v) => !v)}
          data-testid="wallet-connect"
          data-state="connected"
          data-k="wallet"
          className={WALLET_BOX}
          aria-label={`Wallet: ${displayAddress}`}
          aria-expanded={menuOpen}
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-long" />{displayAddress}
        </button>
        {menuOpen && (
          <div className={WALLET_MENU}>
            <div className="fig break-all px-2.5 py-2 text-[11.5px] leading-4 text-soft">
              {publicKey.toBase58()}
            </div>
            <div className="my-1 h-px bg-line" />
            {getNetwork() === "mainnet" ? null : <Link
              href="/faucet"
              onClick={() => setMenuOpen(false)}
              className={menuItemCls}
            >
              Get test funds
            </Link>}
            <button
              data-k="item"
              type="button"
              onClick={() => {
                void copyAddress(publicKey.toBase58(), toast);
                setMenuOpen(false);
              }}
              className={menuItemCls}
            >
              Copy address
            </button>
            <button
              data-k="item"
              type="button"
              onClick={() => {
                void disconnect();
                setMenuOpen(false);
              }}
              className={menuItemCls}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  // Not connected: always the picker. With no extension the only ready wallet is the
  // always-Loadable Solflare adapter, and a lone "Connect Solflare" button left Phantom and
  // Backpack unreachable (v2.2 QA 2026-10-16). Supported wallets missing from this browser are
  // listed as install links.
  const missingWallets = SUPPORTED_WALLETS.filter(
    (s) => !readyWallets.some((w) => w.adapter.name === s.name),
  );
  // a phone browser with no wallet: said first what to do. On iOS Safari the bare Solflare row goes where "Open in Solflare" goes, so it is left out there; elsewhere it loads Solflare's own connect code
  const noWallet = phone && readyWallets.every((w) => w.readyState !== WalletReadyState.Installed);
  const offered = noWallet && isIosAndRedirectable() ? readyWallets.filter((w) => w.adapter.name !== "Solflare") : readyWallets;
  return (
    <div className="relative" ref={menuRef}>
      <button
        onClick={() => { countStep("wallet_asked"); setMenuOpen((v) => !v); }}
        data-testid="wallet-connect"
        data-state="disconnected"
        aria-expanded={menuOpen}
        data-k="wallet"
        className={buttonCls("act")}
      >
        Connect wallet
      </button>
      {menuOpen && (
        <div className={WALLET_MENU}>
          {noWallet ? (
            <p data-testid="wallet-none" className="px-2.5 py-2 text-soft">
              No wallet yet? Install Phantom, then come back and press Open in Phantom.{" "}
              {getNetwork() === "mainnet" ? null : <Link href="/try" onClick={() => setMenuOpen(false)} className="-my-2 inline-block py-2 text-act hover:underline">How to try it</Link>}
            </p>
          ) : null}
          {offered.map((w) => (
            <button
              data-k="item"
              type="button"
              key={w.adapter.name}
              onClick={() => void handleConnect(w.adapter.name)}
              className={menuItemCls}
            >
              {w.adapter.icon ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={w.adapter.icon} alt="" className="h-4 w-4 rounded-sm" />
              ) : null}
              {w.adapter.name}
            </button>
          ))}
          {offered.length > 0 && missingWallets.length > 0 ? (
            <div className="my-1 h-px bg-line" />
          ) : null}
          {noWallet ? (
            <>
              {/* a phone browser holds no wallet: the page is opened inside the wallet's own browser instead */}
              {OPEN_IN.map((o) => <a key={o.name} data-testid={`wallet-open-in-${o.name.toLowerCase()}`} href={o.url(window.location.href, window.location.origin)} className={menuItemCls}>Open in {o.name}</a>)}
              <div className="my-1 h-px bg-line" />
            </>
          ) : null}
          {missingWallets.map((s) => (
            <a
              key={s.name}
              href={s.installUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => setMenuOpen(false)}
              className={menuItemCls}
            >
              Install {s.name}
            </a>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * UX WP-10 (audit CN-1): one plain line for a failed connect (never swallowed). A cancel in the
 * wallet is quiet (null): the user just tries again.
 */
export function connectErrorLine(e: unknown, walletName: string): string | null {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (/reject|cancel|declin|closed/i.test(msg)) return null;
  // select() has not settled when connect() runs; the adapter's autoConnect connects the selected wallet right after, so this is not a failure
  if (isLeanEngine() && /WalletNotSelected/i.test(msg)) return null;
  if (/not ?installed|not found|NotReady/i.test(msg)) return `${walletName} isn't installed in this browser. Install it, then connect again.`;
  if (/locked|unlock/i.test(msg)) return `Unlock ${walletName} and try again.`;
  return `Couldn't connect to ${walletName}. Try again.`;
}
