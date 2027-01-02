"use client";

import { useEffect, useState } from "react";
import type { Connection } from "@solana/web3.js";
import type { EngineAdapter } from "@/lib/engine/types";
import { createAddonsContext, AddonsNotLoadedError } from "@/lib/engine/addons/loader";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";

/** The add-on context (null while loading / when no add-on manifest is configured; `loaded` = the first answer, or a refusal, is in; `retrying` = it said that it could not be read, and is still trying) + which add-ons this deployment has. */
export function useAddons(adapter: EngineAdapter | null, connection: Connection, manifest?: unknown, retryMs = 5000, giveUpMs = 20_000): { ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null; loaded: boolean; retrying?: boolean } {
  const [state, setState] = useState<{ ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null; loaded: boolean; retrying?: boolean }>({ ctx: null, caps: null, error: null, loaded: false });
  useEffect(() => {
    let live = true;
    const t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!adapter) { setState({ ctx: null, caps: null, error: null, loaded: false }); return; }
    const load = () => createAddonsContext(connection, adapter, manifest)
      .then((r) => { if (live) setState({ ctx: r?.ctx ?? null, caps: r?.caps ?? null, error: null, loaded: true }); })
      .catch((e) => {
        if (!live) return;
        // a failed read is "not loaded yet", not "off": try again (a refusal such as a non-6-decimals mint stays an error)
        if (e instanceof AddonsNotLoadedError) {
          // keep retrying, but after giveUpMs (4 retries at the default 5 s) say so instead of "loading" forever; a later success clears it
          const gaveUp = Date.now() - t0 >= giveUpMs;
          setState({ ctx: null, caps: null, error: gaveUp ? e.message : null, loaded: gaveUp, retrying: true });
          timer = setTimeout(load, retryMs); return;
        }
        setState({ ctx: null, caps: null, error: e instanceof Error ? e.message : String(e), loaded: true });
      });
    load();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [adapter, connection, manifest, retryMs]);
  return state;
}
