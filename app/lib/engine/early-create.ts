/**
 * /create before the app is there (snapshot.ts bootScript): the <head> script asks for the trending list, writes its first rows into the server's frame (components/lean/app/CreateFrame)
 * and keeps a press on one. The app takes both over here. To look at and to choose only: what a token may do is checked where it always was.
 */
import { parseQualifying, type TokenResult } from "@/lib/feeds/client";

/** an answer older than this is not taken over: the page asks again */
export const EARLY_MS = 30_000;
interface Boot { trend?: Promise<unknown>; trending?: unknown; trendAt?: number; pick?: string; picked?: string }
const boot = (): Boot | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { __LEAN_BOOT__?: Boot }).__LEAN_BOOT__);
const young = (b: Boot): boolean => b.trendAt === undefined || Date.now() - b.trendAt < EARLY_MS;

/** the list that has arrived already, for the first draw; undefined = none */
export function bootTrending(): TokenResult[] | undefined {
  const b = boot();
  return b?.trend && young(b) ? parseQualifying(b.trending) ?? undefined : undefined;
}
/** the list the <head> script asked for, once; null = there is none to take, ask as usual */
export async function takeBootTrending(): Promise<TokenResult[] | null> {
  const b = boot(), p = b?.trend;
  if (!b || !p) return null;
  b.trend = undefined;
  try { const j = await p; return young(b) ? parseQualifying(j) : null; } catch { return null; }
}
/** the token pressed in the frame, once */
export function takeEarlyPick(): string | undefined {
  const b = boot(), m = b?.pick;
  if (b) b.pick = undefined;
  return m && window.location.pathname.replace(/\/$/, "") === "/create" ? m : undefined;
}
