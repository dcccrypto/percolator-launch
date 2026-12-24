"use client";

import { useEffect, useState } from "react";

/** Fault injection for the browser path. Inert unless NEXT_PUBLIC_OBS_SELFTEST=1 at build time. */
export function ObsSelftest(): null {
  const [boom, setBoom] = useState(false);
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_OBS_SELFTEST === "1" && window.location.hash === "#obs-selftest-throw") setBoom(true);
  }, []);
  if (boom) throw new Error(`obs-selftest: injected client error ${new Date().toISOString()}`);
  return null;
}
