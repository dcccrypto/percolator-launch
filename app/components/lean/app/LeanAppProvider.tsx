"use client";

/**
 * One Lean engine adapter and one add-on context for the whole app (mounted once in app/providers.tsx on a Lean build), so every page shares
 * them across client navigation, plus one shared account and one shared markets instance (useLeanAccount / useLeanMarkets) so the action guards
 * span every panel.
 */
import { createContext, useContext, useMemo, useSyncExternalStore, type FC, type ReactNode } from "react";
import type { Connection, PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLeanAdapter, useLeanData, useLeanActions, type LeanData, type LeanActions } from "@/hooks/lean/useLeanEngine";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";
import type { EngineAdapter, EngineInfo } from "@/lib/engine/types";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";
import { setVisitorReads } from "@/lib/engine/snapshot";
import { invalidateReads } from "@/lib/engine/poll";
import { justLaunched, missingLaunched, onLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { closedMarketsOf, sameRead, type MarketItem } from "@/lib/engine/addons/views/read";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { useFeed } from "@/hooks/lean/useFeed";
import { isLive } from "@/lib/feed/store";
import { overlayMarks } from "@/lib/feed/overlay";
import { DataAgeStrip } from "./DataAgeStrip";

export interface LeanApp {
  adapter: EngineAdapter | null;
  info: EngineInfo | null;
  /** the deployment could not be loaded (plain sentence) */
  error: string | null;
  connection: Connection;
  addons: { ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null; loaded: boolean };
}

type LeanAccount = LeanData & { actions: LeanActions; wallet: PublicKey | null; quoteDecimals: number };
type LeanMarkets = MarketLimitsData & { loaded: boolean; addonsError: string | null };

const Ctx = createContext<LeanApp | null>(null);
const AccountCtx = createContext<LeanAccount | null>(null);
const MarketsCtx = createContext<LeanMarkets | null>(null);

/**
 * The account and markets hooks run ONCE here, not per panel: their in-flight guard and busy flag must span every panel on a page (a trade
 * pending in the ticket disables Close in Positions and Withdraw in the account panel), and one wallet prompt at a time.
 */
/**
 * A market with no live price refuses opens on chain (closes still work), the same effect as the relay's halt bit: set that bit on the item so every
 * page (status badge "Closes only", the ticket's block line) says so before the user presses, and list the markets with a live price first.
 */
export function withStaleMarkets(items: MarketItem[] | undefined): MarketItem[] | undefined {
  if (!items) return items;
  const marked = items.map((it) => (isMarketStale(it) && !it.halted ? { ...it, halted: true } : it));
  return sameRead(items, [...marked.filter((it) => !isMarketStale(it)), ...marked.filter((it) => isMarketStale(it))]);
}

const NONE: readonly MarketItem[] = [];
export const LeanAppProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const { adapter, info, error, connection } = useLeanAdapter();
  const addons = useAddons(adapter, connection);
  const value = useMemo(() => ({ adapter, info, error, connection, addons }), [adapter, info, error, connection, addons]);
  const w = useWalletCompat();
  const wallet = w.publicKey ?? null;
  // set while rendering, so it holds before any read of this render starts: with a wallet every read is live, and nothing a visitor's file gave is kept
  if (typeof window !== "undefined" && setVisitorReads(!wallet)) invalidateReads();
  const data = useLeanData(adapter, connection, wallet);
  const actions = useLeanActions(adapter, connection, data.refresh, data.seedAccount);
  const account: LeanAccount = { ...data, actions, wallet, quoteDecimals: info?.quoteDecimals ?? 6 };
  const m = useMarketLimits(addons.ctx, wallet);
  const mine = useSyncExternalStore(onLaunched, justLaunched, () => NONE);
  const items = useMemo(() => {
    const read = withStaleMarkets(m.items);
    const add = read ? missingLaunched(read, mine, wallet, closedMarketsOf(read).map((c) => c.market)) : [];
    return read && add.length ? sameRead(read, [...add, ...read]) : read;
  }, [m.items, mine, wallet]);
  // what is DISPLAYED takes the pushed mark while the feed is live (lib/feed/overlay.ts); the list the send paths read from (`m` inside useMarketLimits) is the chain's own
  const feed = useFeed(), live = isLive(feed);
  const readAt = useMemo(() => Date.now(), [m.items]);
  const shown = useMemo(() => (items ? (overlayMarks(items, feed.marks, readAt, live) as MarketItem[]) : items), [items, feed.marks, readAt, live]);
  const markets: LeanMarkets = { ...m, items: shown, loaded: addons.loaded, addonsError: addons.error };
  return (
    <Ctx.Provider value={value}>
      <AccountCtx.Provider value={account}>
        <MarketsCtx.Provider value={markets}><DataAgeStrip readAt={items ? readAt : null} />{children}</MarketsCtx.Provider>
      </AccountCtx.Provider>
    </Ctx.Provider>
  );
};

const OUTSIDE = "outside LeanAppProvider (the page is rendered on a non-Lean build)";

export function useLeanApp(): LeanApp {
  const v = useContext(Ctx);
  if (!v) throw new Error(`useLeanApp ${OUTSIDE}`);
  return v;
}

/** the connected wallet's trading account (collateral, equity, positions), its quote-token balance and the account actions (one shared instance) */
export function useLeanAccount(): LeanAccount {
  const v = useContext(AccountCtx);
  if (!v) throw new Error(`useLeanAccount ${OUTSIDE}`);
  return v;
}

/** every launcher / risk-controlled market with mark, funding, limits, trading state and the wallet's position, plus the trade / enable actions (one shared instance) */
export function useLeanMarkets(): LeanMarkets {
  const v = useContext(MarketsCtx);
  if (!v) throw new Error(`useLeanMarkets ${OUTSIDE}`);
  return v;
}

/** devnet faucet (test USDC + a little SOL), when the server has it on */
export function useLeanAppFaucet() {
  const app = useLeanApp();
  const w = useWalletCompat();
  return useLeanFaucet(w.publicKey?.toBase58() ?? null, app.info?.quoteMint.toBase58() ?? null);
}
