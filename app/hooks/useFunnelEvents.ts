"use client";

import { useEffect } from "react";
import { trackMarketCreated, trackWizardStarted } from "@/lib/funnel";

/** Sends wizard_started once when the create wizard mounts (see lib/funnel.ts for the once-per-session rule). */
export function useWizardStartedEvent(resumed: boolean): void {
  useEffect(() => {
    trackWizardStarted({ resumed });
    // Mount-only: resumed is fixed for the page's life (it comes from the URL).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Sends market_created when the launch has fully succeeded for `marketAddress`. */
export function useMarketCreatedEvent(marketAddress: string | null | undefined, success: boolean): void {
  useEffect(() => {
    if (success && marketAddress) trackMarketCreated(marketAddress);
  }, [success, marketAddress]);
}
