"use client";

/**
 * The last known market list (lib/engine/look.ts), kept on screen while the live one is missing, and the retries for it: every 2 s while there is nothing to show at all, and slower once there is. The retry asks only for the server's
 * public file, which everybody shares and which does not count against a visitor's RPC calls.
 */
import { useEffect, useRef, useState } from "react";
import { snapshotUrl, MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { startLook } from "@/lib/engine/first-look";
import { keptFile, KEEP_EVERY_MS } from "@/lib/engine/kept";
import type { Look } from "@/lib/engine/look";

/** waits before the file is asked for again while there is no live list */
export const LOOK_RETRY_MS = [2_000, 2_000, 2_000, 3_000] as const;
export const LOOK_RETRY_SLOW_MS = 5_000;
/** the <head> script's file is waited for this long before the browser's own copy is shown */
export const FILE_PATIENCE_MS = 700;
/** with a live list, the browser's copy is refreshed this often, so that a reload while reads fail has a recent one */
export const KEEP_REFRESH_MS = 120_000;

const hidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";

/** `live`: the page's own list is there and whole. `failing`: a read of the page has failed */
export function useLook(live: boolean, failing: boolean): Look | null {
  const [look, setLook] = useState<Look | null>(null);
  const now = useRef({ look, failing }); now.current = { look, failing };
  useEffect(() => {
    if (live) { setLook(null); return; }
    let on = true, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const put = (l: Look | null) => { if (on && l) setLook((had) => (had && had.at >= l.at ? had : l)); };
    const lib = () => import("@/lib/engine/look");
    // the <head> script's file first (the usual case, a third of a second after the code); without a recent one, whatever list this browser or that file still has
    void (async () => {
      const coming = startLook();
      // a file that hangs does not keep the list this browser already has off the screen
      const slow = setTimeout(() => { void lib().then((l) => l.lookKept()).then(put).catch(() => {}); }, FILE_PATIENCE_MS);
      const first = await coming.finally(() => clearTimeout(slow));
      put(first);
      if (!first || Date.now() - first.at >= MAX_TOTAL_AGE_MS) put(await (await lib()).lookHere());
    })().catch(() => {});
    const next = () => { timer = setTimeout(async () => {
      const { look: had, failing: bad } = now.current;
      // a list that is recent and a page whose reads have not failed: it is only still loading, nothing is asked twice
      if (!hidden() && (bad || !had || Date.now() - had.at >= MAX_TOTAL_AGE_MS)) {
        try { put(await (await lib()).lookAgain(snapshotUrl(window.location.pathname), had?.at ?? 0)); } catch { /* the next try */ }
      }
      if (on) { tries++; next(); }
    }, now.current.look ? LOOK_RETRY_MS[tries] ?? LOOK_RETRY_SLOW_MS : LOOK_RETRY_MS[0]); };
    next();
    return () => { on = false; if (timer) clearTimeout(timer); };
  }, [live]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      const had = keptFile();
      if (!hidden() && (!had || Date.now() - had.at >= KEEP_REFRESH_MS - KEEP_EVERY_MS)) void import("@/lib/engine/snapshot").then((s) => s.requestFile(s.SNAPSHOT_PATH));
    }, KEEP_REFRESH_MS);
    return () => clearInterval(t);
  }, [live]);
  return live ? null : look;
}
