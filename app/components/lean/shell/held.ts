/**
 * Whether this browser's wallet had open positions the last time: the room for their bar is then kept from the first picture on, so nothing moves when they have been read. The <head> script
 * (lib/engine/snapshot.ts) puts the mark on <html> before anything is drawn, the style sheet gives the room its height, and the bar corrects it once the positions are known.
 */
import { HELD_ATTR, HELD_KEY } from "@/lib/engine/snapshot";

/** the mark still stands: a position is remembered and no wallet has come yet to say whether it is still there (PositionsRoom takes the mark away when none comes; on the trade page it stays) */
export const heldBefore = (): boolean => typeof document !== "undefined" && document.documentElement.hasAttribute(HELD_ATTR);
/** what the wallet holds in this market; null = not known, also while a wallet is still connecting */
export const holdsHere = (it: { position?: unknown; walletUnknown?: boolean } | null | undefined, w: { publicKey?: unknown; connecting?: boolean }, /** a session is signed in: its wallet can still come, or is locked */ session = false): boolean | null => (it?.position ? true : (w.publicKey ? it?.walletUnknown : w.connecting || session || heldBefore()) ? null : false);

/** does the wallet hold anything in this list? null = the list does not say. `unread`: a part of it could not be read (shared.tsx walletUnread) */
export const heldIn = (items: readonly { position?: unknown; walletUnknown?: boolean }[] | null | undefined, wallet: boolean, unread = false): boolean | null => (!wallet || !items ? null : items.some((x) => x.position) ? true : unread || items.some((x) => x.walletUnknown) ? null : false);

export function setHeld(held: boolean): void {
  if (typeof document === "undefined") return;
  if (held) document.documentElement.setAttribute(HELD_ATTR, ""); else document.documentElement.removeAttribute(HELD_ATTR);
  try { if (held) localStorage.setItem(HELD_KEY, "1"); else localStorage.removeItem(HELD_KEY); } catch { /* no storage: the bar comes when it is known */ }
}
