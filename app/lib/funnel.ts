"use client";

/**
 * Launch-funnel events (O-KPI-VIEWS): wizard started -> market created, and wallet connected -> first fill.
 *
 * They go through the app's existing `track()` (GA4 + Vercel Web Analytics); nothing new is added and nothing is sent to
 * any other service. The indexer's kpi_* views are the source of truth for counts; these events only show where
 * visitors drop off before a market or a fill exists.
 *
 * Scope: every "first" is per browser (localStorage / sessionStorage), not global. A wallet that already traded from
 * another browser still fires first_fill here. Wallet addresses are used only as local storage keys and are never sent;
 * event props carry the public market address, the side and whole seconds.
 */
import { track } from "@/lib/analytics";
import { ANALYTICS_EVENTS } from "@/lib/analytics-config";

export const FUNNEL_STORAGE_KEY = "percolator-funnel-v1";
export const FUNNEL_WIZARD_SESSION_KEY = "percolator-funnel-wizard-started";

interface FunnelState {
  /** wallet -> ms epoch of its first connect in this browser */
  connectedAt: Record<string, number>;
  /** wallet -> ms epoch of its first fill seen in this browser */
  firstFillAt: Record<string, number>;
  /** market address -> true once market_created was sent */
  marketCreated: Record<string, true>;
}

const empty = (): FunnelState => ({ connectedAt: {}, firstFillAt: {}, marketCreated: {} });

function load(): FunnelState {
  try {
    const raw = localStorage.getItem(FUNNEL_STORAGE_KEY);
    if (!raw) return empty();
    const p = JSON.parse(raw) as Partial<FunnelState>;
    return { ...empty(), connectedAt: p.connectedAt ?? {}, firstFillAt: p.firstFillAt ?? {}, marketCreated: p.marketCreated ?? {} };
  } catch {
    return empty();
  }
}

function save(s: FunnelState): void {
  try {
    localStorage.setItem(FUNNEL_STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: events may repeat, which is harmless for a funnel */
  }
}

/** The create wizard was opened. Once per tab session (a reload or a second wizard in the same tab does not repeat it). */
export function trackWizardStarted(opts: { resumed: boolean }): void {
  if (typeof window === "undefined") return;
  try {
    if (sessionStorage.getItem(FUNNEL_WIZARD_SESSION_KEY)) return;
    sessionStorage.setItem(FUNNEL_WIZARD_SESSION_KEY, "1");
  } catch {
    /* no sessionStorage: send anyway */
  }
  track(ANALYTICS_EVENTS.WIZARD_STARTED, { resumed: opts.resumed });
}

/** All six launch steps finished for this market. Once per market per browser. */
export function trackMarketCreated(marketAddress: string): void {
  if (typeof window === "undefined" || !marketAddress) return;
  const s = load();
  if (s.marketCreated[marketAddress]) return;
  s.marketCreated[marketAddress] = true;
  save(s);
  track(ANALYTICS_EVENTS.MARKET_CREATED, { market: marketAddress });
}

/**
 * A wallet connected. Records the wallet's first connect time (the start of the connect -> first-trade clock) and sends
 * wallet_connected once per wallet per tab session.
 */
export function trackWalletConnected(wallet: string): void {
  if (typeof window === "undefined" || !wallet) return;
  const s = load();
  const returning = s.connectedAt[wallet] !== undefined;
  if (!returning) {
    s.connectedAt[wallet] = Date.now();
    save(s);
  }
  const sessionKey = `${FUNNEL_STORAGE_KEY}:connected:${wallet}`;
  try {
    if (sessionStorage.getItem(sessionKey)) return;
    sessionStorage.setItem(sessionKey, "1");
  } catch {
    /* send anyway */
  }
  track(ANALYTICS_EVENTS.WALLET_CONNECTED, { returning });
}

/**
 * A confirmed fill (full or partial; a zero fill never reaches here) for this wallet. The first one per wallet per browser
 * sends first_fill, and connect_to_first_trade with the seconds since that wallet's first connect when it is known.
 */
export function trackFirstFill(opts: { wallet: string | null; market: string; side: "long" | "short"; funded: boolean }): void {
  if (typeof window === "undefined" || !opts.wallet) return;
  const s = load();
  if (s.firstFillAt[opts.wallet] !== undefined) return;
  const now = Date.now();
  s.firstFillAt[opts.wallet] = now;
  save(s);
  track(ANALYTICS_EVENTS.FIRST_FILL, { market: opts.market, side: opts.side, funded: opts.funded });
  const connected = s.connectedAt[opts.wallet];
  if (connected !== undefined && now >= connected) {
    track(ANALYTICS_EVENTS.CONNECT_TO_FIRST_TRADE, { seconds: Math.round((now - connected) / 1000), market: opts.market });
  }
}
