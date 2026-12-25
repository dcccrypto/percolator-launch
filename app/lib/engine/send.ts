/**
 * Send an EnginePlan through the app's wallet. Reuses `sendTx` (lib/tx.ts) so the wallet quirks the app already
 * handles (Privy re-signing, Lighthouse injection, blockhash expiry, ambiguous-outcome handling) apply unchanged;
 * fresh-account keypairs go in `signers`.
 */
import type { Connection } from "@solana/web3.js";
import { sendTx, type WalletLike } from "@/lib/tx";
import type { EngineAdapter, EnginePlan } from "./types";
import { invalidateReads } from "./poll";

/** Lean transactions are heavier than the wrapper's (per-leg RefreshLeg + CPI to the matcher): same ceiling the SDK uses. */
export const ENGINE_TX_COMPUTE_UNITS = 1_000_000;

/** Core's StartWindDown (op 14, a single byte) ends a market for everyone, for good. No press in this app may do that, so no transaction with one in it is ever signed. */
export const endsMarket = (ix: { data: Uint8Array }): boolean => ix.data.length === 1 && ix.data[0] === 14;

export async function sendPlan(a: { connection: Connection; wallet: WalletLike; plan: EnginePlan; computeUnits?: number; /** extra send attempts after a failed one (sendTx re-signs on a blockhash expiry); a flow that must prompt once passes 0 */ maxRetries?: number }): Promise<string> {
  if (a.plan.instructions.some(endsMarket)) throw new Error("This would end the market for everyone. The app does not do that. Nothing was sent.");
  invalidateReads(); // a read shared with the polls must never be older than the user's own send
  try {
    return await sendTx({ connection: a.connection, wallet: a.wallet, instructions: a.plan.instructions, signers: a.plan.signers, computeUnits: a.computeUnits ?? ENGINE_TX_COMPUTE_UNITS, ...(a.maxRetries !== undefined ? { maxRetries: a.maxRetries } : {}) });
  } finally { invalidateReads(); }
}

/** The program's custom error number in a thrown error (message or logs), or null. */
export function errorCodeOf(e: unknown): number | null {
  const parts: string[] = [];
  const o = e as { message?: unknown; logs?: unknown; cause?: unknown } | null;
  if (o && typeof o === "object") {
    if (typeof o.message === "string") parts.push(o.message);
    if (Array.isArray(o.logs)) parts.push(...o.logs.map(String));
    if (o.cause) { const c = errorCodeOf(o.cause); if (c !== null) return c; }
  } else if (e != null) parts.push(String(e));
  const text = parts.join("\n");
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (hex) return parseInt(hex[1], 16);
  const json = /"Custom"\s*:\s*(\d+)/.exec(text);
  if (json) return Number(json[1]);
  const plain = /\bCustom\((\d+)\)|custom(?: program)? error:? (\d+)/i.exec(text);
  return plain ? Number(plain[1] ?? plain[2]) : null;
}

export class EngineRefusal extends Error {
  constructor(readonly code: number | null, readonly name_: string, readonly flow: string, cause?: unknown) {
    super(code === null ? `${flow} failed` : `${flow}: ${name_}`, { cause });
    this.name = "EngineRefusal";
  }
}

/**
 * Plan -> send, re-planning on the adapter's transient refusals (oracle same-slot / stale / stale leg). `plan` is a
 * thunk because the accounts a plan touches (leg refreshes, the LP's legs) are read fresh each time.
 */
export async function sendWithRetry(a: {
  adapter: EngineAdapter; connection: Connection; wallet: WalletLike; plan: () => Promise<EnginePlan>;
  attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void>; sender?: typeof sendPlan;
}): Promise<{ signature: string; plan: EnginePlan }> {
  const n = a.attempts ?? 6, send = a.sender ?? sendPlan, sleep = a.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: unknown, flow = "transaction";
  for (let i = 0; i < n; i++) {
    const plan = await a.plan();
    flow = plan.label;
    try {
      return { signature: await send({ connection: a.connection, wallet: a.wallet, plan }), plan };
    } catch (e) {
      last = e;
      const code = errorCodeOf(e);
      if (a.adapter.isTransientError(code)) { await sleep(a.delayMs ?? 1500); continue; }
      throw code === null ? e : new EngineRefusal(code, a.adapter.explainError(e), flow, e);
    }
  }
  const code = errorCodeOf(last);
  throw new EngineRefusal(code, code === null ? "unknown" : a.adapter.explainError(last), flow, last);
}
