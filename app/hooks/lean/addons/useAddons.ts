"use client";

import { useEffect, useState } from "react";
import type { Connection } from "@solana/web3.js";
import type { EngineAdapter } from "@/lib/engine/types";
import { createAddonsContext, AddonsNotLoadedError } from "@/lib/engine/addons/loader";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";

/** The add-on context (null while loading / when no add-on manifest is configured) + which add-ons this deployment has. */
export function useAddons(adapter: EngineAdapter | null, connection: Connection, manifest?: unknown, retryMs = 5000): { ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null } {
  const [state, setState] = useState<{ ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null }>({ ctx: null, caps: null, error: null });
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!adapter) { setState({ ctx: null, caps: null, error: null }); return; }
    const load = () => createAddonsContext(connection, adapter, manifest)
      .then((r) => { if (live) setState({ ctx: r?.ctx ?? null, caps: r?.caps ?? null, error: null }); })
      .catch((e) => {
        if (!live) return;
        // a failed read is "not loaded yet", not "off": try again (a refusal such as a non-6-decimals mint stays an error)
        if (e instanceof AddonsNotLoadedError) { setState({ ctx: null, caps: null, error: null }); timer = setTimeout(load, retryMs); return; }
        setState({ ctx: null, caps: null, error: e instanceof Error ? e.message : String(e) });
      });
    load();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [adapter, connection, manifest, retryMs]);
  return state;
}
