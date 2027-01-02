"use client";
import { useSlotSeconds } from "@/hooks/lean/useSlotSeconds";
import { useConnectionCompat } from "@/hooks/useWalletCompat";

/** Asks the chain once how long a slot takes, so that the times the app shows are this network's. Renders nothing. */
export function SlotSecondsLearner(): null {
  const { connection } = useConnectionCompat();
  useSlotSeconds(connection);
  return null;
}
