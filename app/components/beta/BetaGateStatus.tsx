"use client";
/**
 * v22dev item 14: one line under the deposit form: on the beta list or not, and the room left
 * (min(wallet cap - deposited, global cap - global deposited), lib/v22/beta-gate.ts). Flag off or not read: nothing.
 */
import { useBetaGate } from "@/hooks/useBetaGate";
import { BETA_GATE_COPY } from "@/lib/v22/copy";

export function formatAtoms(atoms: bigint, decimals: number, symbol: string): string {
  const base = 10n ** BigInt(decimals);
  const whole = atoms / base;
  const frac = Number(atoms % base) / Number(base);
  const n = Number(whole) + frac;
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${symbol}`;
}

export function BetaGateStatus({ decimals = 6, symbol = "USDC" }: { decimals?: number; symbol?: string }) {
  const { enabled, gate, room } = useBetaGate();
  if (!enabled || !gate || !room) return null;
  if (!room.listed) {
    return (
      <p data-testid="beta-status" data-listed="0" className="text-[11px] text-[var(--warning)]">
        {BETA_GATE_COPY.notOnList}
      </p>
    );
  }
  return (
    <p data-testid="beta-status" data-listed="1" className="text-[11px] text-[var(--text-secondary)]">
      {BETA_GATE_COPY.onList} {BETA_GATE_COPY.room(formatAtoms(room.walletRoomAtoms, decimals, symbol), formatAtoms(room.globalRoomAtoms, decimals, symbol))}
    </p>
  );
}
