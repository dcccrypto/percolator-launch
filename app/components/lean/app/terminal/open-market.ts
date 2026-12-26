"use client";

/**
 * Another market without another page: the address changes, the page stays, and with it the list, the servers' connection and the wallet. Everything that belongs to a market is keyed by it
 * (ticket, chart, typed amounts), so nothing of the old one is left standing over the new one.
 */
import type { MouseEvent } from "react";

/** as it stands when it cannot be decoded: then it is no address either, and the page says so */
const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
/** the market an address of the site names; undefined = none (/trade) */
export const marketInPath = (path: string | null | undefined): string | undefined => { const m = /^\/trade\/([^/?#]+)/.exec(path ?? ""); return m ? decoded(m[1]!) : undefined; };
/** next/navigation follows history.pushState: usePathname has the new address at once, Back goes to the market before */
export function openMarket(address: string): void { if (marketInPath(window.location.pathname) !== address) window.history.pushState(null, "", `/trade/${address}`); }
/** for a link: on the trade page a plain press stays on the page; a new tab or window is still the browser's, and so is the way there from any other page */
export const openHere = (address: string, then?: () => void) => (e: MouseEvent): void => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (/^\/trade(\/|$)/.test(window.location.pathname)) { e.preventDefault(); openMarket(address); }
  then?.();
};
