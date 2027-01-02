/**
 * Send an EnginePlan through the app's wallet. Reuses `sendTx` (lib/tx.ts) so the wallet quirks the app already
 * handles (Privy re-signing, Lighthouse injection, blockhash expiry, ambiguous-outcome handling) apply unchanged;
 * fresh-account keypairs go in `signers`.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import { sendTx, type TestedAhead, type WalletLike } from "@/lib/tx";
import { isRefusedAfterSigning } from "@/lib/error-text";
import type { EngineAdapter, EnginePlan } from "./types";
import { invalidateReads, noteSent } from "./poll";

/** The limit when the simulation gives no number (RPC busy): never the reason a transaction fails. The priority fee is charged on the limit, so it is not the normal case. */
export const ENGINE_TX_COMPUTE_UNITS = 1_000_000;
/** Transactions signed together with one before them cannot be simulated yet: five times the most any of them has used (22k, percolator-lean#80 and devnet). */
export const BATCH_TX_COMPUTE_UNITS = 120_000;

/**
 * Core's StartWindDown (op 14) ends a market for everyone, for good. One press may do that: "End the market and leave" (seat/plans.ts planEnd), for the market it was pressed on, once.
 * Its plan carries that press (`EnginePlan.ends`); a transaction with an op 14 from anywhere else is never signed.
 * Core looks at the first byte only (what follows is ignored); another program's op 14 is something else.
 */
export const endsMarket = (ix: { programId: PublicKey; data: Uint8Array }): boolean => ix.data[0] === 14 && (cores.size === 0 || cores.has(ix.programId.toBase58()));
/** Core's addresses in the deployments this page has loaded (LeanAdapter says them); while none is known every op 14 counts */
const cores = new Set<string>();
export const noteCore = (program: PublicKey): void => { cores.add(program.toBase58()); };

/** the press that may end `market`, good for one transaction */
export class EndPress { constructor(readonly market: PublicKey) {} }
const pressed = new WeakSet<EndPress>();
/** only planEnd makes one (a row in send-end.test.ts looks through the app's files for others) */
export const endPress = (market: PublicKey): EndPress => { const p = new EndPress(market); pressed.add(p); return p; };
/** every way to a signature asks this first: here, and launcher/open.ts for transactions signed together */
export function refuseEnd(plan: Pick<EnginePlan, "instructions" | "ends">): void {
  const ends = plan.instructions.filter(endsMarket); if (!ends.length) return;
  const p = plan.ends, mine = !!p && pressed.delete(p);
  if (!mine || ends.length !== 1 || !ends[0]!.keys[0]?.pubkey.equals(p.market)) throw new Error("This would end the market for everyone. The app does not do that here. Nothing was sent.");
}

export async function sendPlan(a: { connection: Connection; wallet: WalletLike; plan: EnginePlan; computeUnits?: number; /** extra send attempts after a failed one (sendTx re-signs on a blockhash expiry); a flow that must prompt once passes 0 */ maxRetries?: number; /** the test run of this very plan, made ahead of the press */ tested?: TestedAhead; /** SendTxParams.quick */ quick?: () => void }): Promise<string> {
  refuseEnd(a.plan);
  invalidateReads(); // a read shared with the polls must never be older than the user's own send
  try {
    const signature = await sendTx({ connection: a.connection, wallet: a.wallet, instructions: a.plan.instructions, signers: a.plan.signers, computeUnitsFromSim: { cap: a.computeUnits ?? ENGINE_TX_COMPUTE_UNITS }, ...(a.maxRetries !== undefined ? { maxRetries: a.maxRetries } : {}), ...(a.tested ? { tested: a.tested } : {}), ...(a.quick ? { quick: a.quick } : {}) }); noteSent(); return signature;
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
  /** throws when the press is over (another wallet, another page): asked before every plan */ check?: () => void;
}): Promise<{ signature: string; plan: EnginePlan }> {
  const n = a.attempts ?? 6, send = a.sender ?? sendPlan, sleep = a.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: unknown, flow = "transaction";
  for (let i = 0; i < n; i++) {
    a.check?.();
    const plan = await a.plan();
    flow = plan.label;
    try {
      return { signature: await send({ connection: a.connection, wallet: a.wallet, plan }), plan };
    } catch (e) {
      last = e;
      const code = errorCodeOf(e);
      if (a.adapter.isTransientError(code) && !isRefusedAfterSigning(e)) { await sleep(a.delayMs ?? 1500); continue; }
      throw code === null ? e : new EngineRefusal(code, a.adapter.explainError(e), flow, e);
    }
  }
  const code = errorCodeOf(last);
  throw new EngineRefusal(code, code === null ? "unknown" : a.adapter.explainError(last), flow, last);
}
