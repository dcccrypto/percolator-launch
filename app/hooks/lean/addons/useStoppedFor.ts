"use client";

import { useEffect, useState } from "react";

/** whole seconds since `on` became true; 0 while it is not */
export function useStoppedFor(on: boolean): number {
  const [s, set] = useState(0);
  useEffect(() => { set(0); if (!on) return; const at = Date.now(), t = setInterval(() => set(Math.floor((Date.now() - at) / 1000)), 1_000); return () => clearInterval(t); }, [on]);
  return s;
}
