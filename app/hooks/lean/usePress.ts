"use client";

/** The press for what this component shows now (lib/engine/press.ts). Call the result at the click, before anything is awaited. */
import { useCallback, useEffect, useRef } from "react";
import { makePress, type Press } from "@/lib/engine/press";

// The wallet connected now, told by the provider that outlives every page: a press that still waits after its page is gone has nobody else to ask.
// undefined = no provider watches, and the component's own last render is all there is
let connected: string | null | undefined;
export function useWatchWallet(wallet: string | null): void {
  connected = wallet; // while rendering: as early as the change is known
  useEffect(() => { connected = wallet; return () => { connected = undefined; }; }, [wallet]);
}

export function usePress(wallet: string | null, market?: string | null): (held?: bigint, follows?: boolean) => Press {
  const now = useRef<{ wallet: string | null; market: string | null }>({ wallet, market: market ?? null }), here = useRef(true);
  now.current = { wallet, market: market ?? null };
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return useCallback((held, follows) => makePress(() => ({ ...now.current, ...(connected !== undefined ? { wallet: connected } : {}), here: here.current, page: typeof location === "undefined" ? "" : location.pathname }), held, follows), []);
}
