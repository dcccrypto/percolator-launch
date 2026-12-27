/**
 * Whether this browser's wallet had open positions the last time: the room for their bar is then kept from the first picture on, so nothing moves when they have been read. The <head> script
 * (lib/engine/snapshot.ts) puts the mark on <html> before anything is drawn, the style sheet gives the room its height, and the bar corrects it once the positions are known.
 */
import { HELD_ATTR, HELD_KEY } from "@/lib/engine/snapshot";

export function setHeld(held: boolean): void {
  if (typeof document === "undefined") return;
  if (held) document.documentElement.setAttribute(HELD_ATTR, ""); else document.documentElement.removeAttribute(HELD_ATTR);
  try { if (held) localStorage.setItem(HELD_KEY, "1"); else localStorage.removeItem(HELD_KEY); } catch { /* no storage: the bar comes when it is known */ }
}
