"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * A press belongs to the wallet (and the market) it was made with. `who` names them. Called at a press, it returns "has that changed, or is this gone from the page?", which a flow asks
 * right before the wallet opens (`stopped`).
 */
export function useStopper(who: string | null): () => () => boolean {
  const now = useRef<string | null>(null);
  useEffect(() => { now.current = who; return () => { now.current = null; }; }, [who]);
  return useCallback(() => { const by = now.current; return () => by === null || now.current !== by; }, []);
}
