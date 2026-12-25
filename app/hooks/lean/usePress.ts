"use client";

/** The press for what this component shows now (lib/engine/press.ts). Call the result at the click, before anything is awaited. */
import { useCallback, useEffect, useRef } from "react";
import { makePress, type Press } from "@/lib/engine/press";

export function usePress(wallet: string | null, market?: string | null): (held?: bigint, follows?: boolean) => Press {
  const now = useRef<{ wallet: string | null; market: string | null }>({ wallet, market: market ?? null }), here = useRef(true);
  now.current = { wallet, market: market ?? null };
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return useCallback((held, follows) => makePress(() => ({ ...now.current, here: here.current, page: typeof location === "undefined" ? "" : location.pathname }), held, follows), []);
}
