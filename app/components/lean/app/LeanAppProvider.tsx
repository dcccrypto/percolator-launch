"use client";

/**
 * One Lean engine adapter and one add-on context for the whole app (mounted once in app/providers.tsx on a Lean build), so every page shares
 * them across client navigation, plus one shared account and one shared markets instance (useLeanAccount / useLeanMarkets) so the action guards
 * span every panel.
 */
import { setShellStatus } from "../shell/status";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FC, type ReactNode } from "react";
import { useSWRConfig } from "swr";
import { usePathname } from "next/navigation";
import type { Connection, PublicKey } from "@solana/web3.js";
import { useWatchWallet } from "@/hooks/lean/usePress";
import { noteHeld } from "@/hooks/lean/useTypedAmount";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLeanAdapter, useLeanData, type LeanData } from "@/hooks/lean/useLeanEngine";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";
import { useSlotSeconds } from "@/hooks/lean/useSlotSeconds";
import type { EngineAdapter, EngineInfo } from "@/lib/engine/types";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";
import { setVisitorReads } from "@/lib/engine/snapshot";
import { invalidateReads, onSent } from "@/lib/engine/poll";
import { lookOnly, startLook } from "@/lib/engine/first-look";
import { useLook } from "@/hooks/lean/useLook";
import { justLaunched, missingLaunched, notReady, onLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { closedMarketsOf, listIncomplete, sameRead, type MarketItem } from "@/lib/engine/addons/views/read";
import { liveSeats, onLive, withLiveSeats } from "@/lib/engine/addons/seat/live";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";
import { useSeatEntries } from "@/hooks/lean/addons/useSeatEntries";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { oldest } from "@/lib/feed/limits";
import { setPageDex } from "@/lib/feed/store";
import { surfaceOf } from "@/lib/feed/surfaces";
import { ListReadAt } from "./displayMarks";
import { DataAge } from "./DataAgeStrip";

export interface LeanApp {
  adapter: EngineAdapter | null;
  info: EngineInfo | null;
  /** the deployment could not be loaded (plain sentence) */
  error: string | null;
  connection: Connection;
  addons: { ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null; loaded: boolean };
}

type LeanAccount = LeanData & { wallet: PublicKey | null; quoteDecimals: number };
type LeanMarkets = MarketLimitsData & {
  /** the last known list, until `items` are there and whole: to look at, and without the wallet's own part (first-look.ts, look.ts) */
  early?: MarketItem[] | undefined;
  /** this device's time of the reads behind `early` */
  earlyAt?: number;
  earlyTokenMarkets?: boolean;
  /** a read this page needs has failed; it is being tried again */
  failing?: boolean;
  loaded: boolean; addonsError: string | null;
};

const Ctx = createContext<LeanApp | null>(null);
const AccountCtx = createContext<LeanAccount | null>(null);
const MarketsCtx = createContext<LeanMarkets | null>(null);

/**
 * The account and markets hooks run ONCE here, not per panel: their in-flight guard and busy flag must span every panel on a page (a trade
 * pending in the ticket disables Close in Positions and Withdraw in the account panel), and one wallet prompt at a time.
 */
/**
 * A market with no live price refuses opens on chain, the same effect as the relay's halt bit: set that bit on the item so every
 * page (status badge "Closes only", the ticket's block line) says so before the user presses, and list the markets with a live price first.
 */
export function withStaleMarkets(items: MarketItem[] | undefined): MarketItem[] | undefined {
  if (!items) return items;
  const marked = items.map((it) => (isMarketStale(it) && !it.halted ? { ...it, halted: true } : it));
  return sameRead(items, [...marked.filter((it) => !isMarketStale(it)), ...marked.filter((it) => isMarketStale(it))]);
}

if (typeof window !== "undefined" && process.env.NODE_ENV !== "test") void startLook();
const NONE: readonly MarketItem[] = [];
/** the reads of a wallet's money that otherwise wait for up to a minute */
const MONEY_READS = new Set(["lp-liquidity", "loss-buffer", "loss-buffers", "creator-earnings", "creator-add", "lean-wallet-sol"]);
export const LeanAppProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const { adapter, info, error, connection } = useLeanAdapter();
  const addons = useAddons(adapter, connection);
  const value = useMemo(() => ({ adapter, info, error, connection, addons }), [adapter, info, error, connection, addons]);
  const w = useWalletCompat();
  const wallet = w.publicKey ?? null;
  useWatchWallet(wallet?.toBase58() ?? null);
  // set while rendering, so it holds before any read of this render starts: with a wallet every read is live, and nothing a visitor's file gave is kept
  if (typeof window !== "undefined" && setVisitorReads(!wallet)) invalidateReads();
  // which numbers an amount on this page depends on (lib/feed/surfaces.ts): those keep their own read interval whatever the push feed says
  const surface = surfaceOf(usePathname());
  const [holds, setHolds] = useState(true), data = useLeanData(adapter, connection, wallet, undefined, surface, holds);
  const account: LeanAccount = { ...data, wallet, quoteDecimals: info?.quoteDecimals ?? 6 };
  const m = useMarketLimits(addons.ctx, wallet, undefined, { ticket: surface.list, maySlow: true }, data.refresh);
  // a wallet with nothing in any market may be read slowly while the push feed is live, like a visitor's page; the list itself keeps its interval by the same rule (useMarketLimits). Known one render later
  const has = !wallet || !m.items || listIncomplete(m.items) || m.items.some((x) => !!x.seat || !!x.position || !!x.walletUnknown); if (has !== holds) setHolds(has);

  const mine = useSyncExternalStore(onLaunched, justLaunched, () => NONE);
  const listed = useMemo(() => {
    const read = withStaleMarkets(m.items);
    const add = read ? missingLaunched(read, mine, wallet, closedMarketsOf(read).map((c) => c.market)) : [];
    return read && add.length ? sameRead(read, [...add, ...read]) : read;
  }, [m.items, mine, wallet]);
  // the creator of a new market waits on this page: the list is read every 30 s and its scan every 60 s, so until the market is there and can be traded it is asked for again every 5 s
  const soon = !!m.items && notReady(m.items, mine, wallet), again = useRef(m.refresh); again.current = m.refresh;
  useEffect(() => { if (!soon) return; const t = setInterval(() => { if (!document.hidden) void again.current(); }, 5_000); return () => clearInterval(t); }, [soon]);
  // the user's own transaction is in: every figure of their money on this page is read again (poll.ts noteSent)
  const { mutate: readAgain } = useSWRConfig(), all = useRef(data.refresh); all.current = data.refresh;
  useEffect(() => onSent(() => { void readAgain((k) => Array.isArray(k) && MONEY_READS.has(k[0] as string)); void again.current(); void all.current(); }), [readAgain]);
  const live = useSyncExternalStore(onLive, liveSeats, liveSeats), items = useMemo(() => withLiveSeats(listed, wallet, live), [listed, wallet, live]);
  useEffect(() => { noteHeld((items ?? []).filter((x) => x.position).map((x) => x.address.toBase58())); }, [items]);
  useSeatEntries(addons.ctx?.conn, addons.ctx?.dep.risk?.program, items);
  useSlotSeconds(addons.ctx?.conn);
  // with a wallet the live list takes a few round trips; the markets themselves are in the page's file already. And where reads are refused, the last known list stays (useLook)
  const whole = !!m.items && !listIncomplete(m.items) && m.items.length > 0, failing = !!error || !!addons.error || !!m.error || listIncomplete(m.items);
  const look = useLook(whole, failing);
  // the line at the foot must not say "Connected" while no market can be read. A failure that is over within seconds is no news
  const part = !!m.items?.length && !m.error; // a list came, only not all of it
  useEffect(() => { if (!failing) { setShellStatus({ unread: false }); return; } const t = setTimeout(() => setShellStatus({ unread: part ? "some" : "all" }), 6_000); return () => clearTimeout(t); }, [failing, part]);
  // a list that was read slowly is held back when an order page opens (usePolled): until the new one is in, the last one is looked at, so the page a click leads to does not start empty
  const me58 = wallet?.toBase58() ?? null, seen = useRef<{ me: string | null; items: MarketItem[]; at: number } | null>(null); if (whole && listed) seen.current = { me: me58, items: listed, at: m.readAt?.() ?? Date.now() };
  const before = !whole && seen.current?.me === me58 ? seen.current : null;
  const lastKnown = useMemo(() => {
    if (whole) return null;
    const mem = before && { items: lookOnly(before.items), at: before.at, tokenMarkets: !!addons.caps?.tokenMarkets };
    return mem && (!look || mem.at >= look.at) ? mem : look;
  }, [whole, before, look, addons.caps]);
  const early = useMemo(() => (lastKnown ? withLiveSeats(withStaleMarkets(lastKnown.items), wallet, live) : undefined), [lastKnown, wallet, live]);
  // `items` is the chain's list and nothing else: orders are sized and priced from it. A pushed mark is only ever drawn as text (displayMarks.tsx), which needs to know how old the list is
  const markets: LeanMarkets = { ...m, items, early, earlyAt: lastKnown?.at, earlyTokenMarkets: lastKnown?.tokenMarkets, failing, loaded: addons.loaded, addonsError: addons.error };
  // nothing at all to show: the page's own reads are tried again soon (2 s, 2 s, 3 s, then every 10 s) and not only at their usual interval
  const blank = !m.items && !early && !!(m.error);
  useEffect(() => {
    if (!blank) return;
    let n = 0, t: ReturnType<typeof setTimeout>;
    const next = () => { t = setTimeout(() => { if (!document.hidden) void again.current(); n++; next(); }, [2_000, 2_000, 3_000][n] ?? 10_000); };
    next();
    return () => clearTimeout(t);
  }, [blank]);
  const dex = info?.dex?.toBase58() ?? null;
  useEffect(() => setPageDex(dex), [dex]);
  const reads = useRef({ data, m }); reads.current = { data, m };
  const [listReadAt] = useState(() => () => reads.current.m.readAt?.() ?? null);
  const [overdue] = useState(() => (t: number) => oldest(reads.current.data.overdue?.(t), reads.current.m.overdue?.(t)));
  const [waiting] = useState(() => (t: number) => oldest(reads.current.data.waiting?.(t), reads.current.m.waiting?.(t)));
  const age = useMemo(() => ({ overdue, waiting }), [overdue, waiting]);
  return (
    <Ctx.Provider value={value}>
      <AccountCtx.Provider value={account}>
        <LiveServers.Provider value={addons.ctx?.dep.orderServers ?? null}><MarketsCtx.Provider value={markets}><ListReadAt.Provider value={listReadAt}><DataAge.Provider value={age}>{children}</DataAge.Provider></ListReadAt.Provider></MarketsCtx.Provider></LiveServers.Provider>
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

/** the connected wallet and its quote-token balance (one shared instance) */
export function useLeanAccount(): LeanAccount {
  const v = useContext(AccountCtx);
  if (!v) throw new Error(`useLeanAccount ${OUTSIDE}`);
  return v;
}

/** every launcher / risk-controlled market with mark, funding, limits, trading state and the wallet's position, plus the creator's actions (one shared instance) */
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
