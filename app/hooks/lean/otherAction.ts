"use client";
/**
 * The wallet action that is out on a page which keeps its own state (Earn, position NFTs, Create). It lives outside the page: leaving the page while the wallet is asked, and coming back,
 * must not give a live button for the same action again, and the trade page must not ask the wallet a second time meanwhile.
 */
import { useSyncExternalStore } from "react";

export interface OtherAction { id: number; name: string }
let out: OtherAction | null = null, ids = 0;
const listeners = new Set<() => void>(), tell = () => listeners.forEach((f) => f());
/** null = another one is out: do not start. Else call it when the action has ended, whatever became of it */
export function startOther(name: string): (OtherAction & { end: () => void }) | null {
  if (out) return null;
  const mine = (out = { id: ++ids, name }); tell();
  return { ...mine, end: () => { if (out?.id === mine.id) { out = null; tell(); } } };
}
export const useOtherAction = (): OtherAction | null => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => out, () => null);
export const __endOtherForTest = () => { out = null; tell(); };
export const STILL_OUT = "Your last action is still waiting for your wallet or the network. If the wallet's window is gone, reload this page.";
