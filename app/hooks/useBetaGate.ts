"use client";
/**
 * v22dev item 14: the beta gate PDA and the connected wallet's allowlist entry (lib/v22/beta-gate.ts), re-read every
 * 30 s while visible. Flag off (NEXT_PUBLIC_BETA_GATE unset): no reads, `enabled: false`.
 */
import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnectionCompat, useWalletCompat } from "@/hooks/useWalletCompat";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import {
  betaAllowPda,
  betaGatePda,
  betaRoom,
  decodeBetaAllow,
  decodeBetaGate,
  isBetaGateEnabled,
  type BetaAllowEntry,
  type BetaGateState,
  type BetaRoom,
} from "@/lib/v22/beta-gate";

export const BETA_GATE_POLL_MS = 30_000;

export interface BetaGateView {
  enabled: boolean;
  /** null until read, or when the gate account is missing / malformed. */
  gate: BetaGateState | null;
  entry: BetaAllowEntry | null;
  room: BetaRoom | null;
  loaded: boolean;
}

export function useBetaGate(): BetaGateView {
  const enabled = isBetaGateEnabled();
  const { connection } = useConnectionCompat();
  const { publicKey } = useWalletCompat();
  const wallet = publicKey ? publicKey.toBase58() : null;
  const [view, setView] = useState<BetaGateView>({ enabled, gate: null, entry: null, room: null, loaded: false });

  const read = useCallback(async () => {
    if (!enabled || !connection) return;
    try {
      const program = new PublicKey(resolveDevnetProgramIds().wrapper);
      const keys = [betaGatePda(program), ...(wallet ? [betaAllowPda(program, new PublicKey(wallet))] : [])];
      const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
      const owned = (i: (typeof infos)[number]) => (i && i.owner.equals(program) ? new Uint8Array(i.data) : null);
      const g = owned(infos[0]);
      const gate = g ? decodeBetaGate(g) : null;
      const e = wallet ? owned(infos[1]) : null;
      const entry = e ? decodeBetaAllow(e) : null;
      setView({ enabled, gate, entry, room: gate ? betaRoom(gate, entry) : null, loaded: true });
    } catch {
      // Keep the last good read; a flaky RPC must not flip the banner.
      setView((v) => ({ ...v, loaded: true }));
    }
  }, [enabled, connection, wallet]);

  useEffect(() => {
    if (!enabled) return;
    void read();
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void read();
    }, BETA_GATE_POLL_MS);
    return () => clearInterval(id);
  }, [enabled, read]);

  return view;
}
