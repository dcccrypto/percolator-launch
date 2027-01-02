import { isLeanEngine } from "./engine/config";
import { SOL_FLOOR_LAMPORTS } from "./sol-floor";
import { errorText, markRefusedAfterSigning } from "@/lib/error-text";
import { Connection, PublicKey as PublicKeyCtor, Transaction, TransactionInstruction, ComputeBudgetProgram, SendTransactionError, SystemProgram, TransactionExpiredBlockheightExceededError, VersionedTransaction } from "@solana/web3.js";
import { assertDevnetConnection } from "@/lib/v22/devnet-guard";
import { noteBlockhash } from "@/lib/v22/sign-guard";
import { MAX_TX_COMPUTE_UNITS, signedComputeUnitLimit, type CuSizing } from "@/lib/compute-budget";
import bs58 from "bs58";
import type { PublicKey, Signer } from "@solana/web3.js";
import { getNetwork } from "@/lib/config";
import { finalTxWireSize, PACKET_DATA_SIZE } from "@/lib/limits/resolved-topup";
// The self-heal, repair and v2.2 tail modules (and the SDK under them) are loaded by sendTx only in the branch that uses them, before anything is signed.
import type { VaultLpRepairResult } from "@/lib/limits/vault-lp-repair";
import type { SeniorDrawRepairResult } from "@/lib/limits/senior-draw-repair";
import type { AccountMeta } from "@solana/web3.js";
import { isRateLimitText } from "@/lib/rate-limit-text";
import { WRAPPER_ERR } from "@/lib/wrapper-errors";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { ANSWER_MS, within } from "@/lib/engine/within";
import type { SelfHealResult } from "@/lib/self-heal";
import { readU64LE } from "@/lib/u64le";
import { isUserDeclineByCode } from "@/lib/tx-v1/wallet-errors";
import { noteTxFailure } from "@/lib/obs/report/press";
import { isFreshAge } from "@/lib/cache-age";

/**
 * PERC-8388: Lighthouse v2 program ID — Blowfish/Phantom wallet middleware injects
 * assertion instructions from this program into transactions. These assertions can
 * fail on-chain for programs Blowfish doesn't understand, causing tx reverts even
 * though the actual program logic is correct.
 */
export const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

/** Wallet shape compatible with both old wallet-adapter and Privy compat layer */
export interface WalletLike {
  publicKey: PublicKey | null;
  signTransaction?: (tx: Transaction) => Promise<Transaction>;
  /**
   * PERC-8388: Atomic sign+send bypasses Lighthouse/Blowfish injection.
   * The wallet signs and sends in one step, so there is no post-sign window
   * for middleware to inject assertion instructions that break our tx.
   * Returns the raw transaction signature bytes.
   */
  signAndSendTransaction?: (tx: Transaction) => Promise<Uint8Array>;
}

export interface SendTxParams {
  connection: Connection;
  wallet: WalletLike;
  instructions: TransactionInstruction[];
  computeUnits?: number;
  signers?: Signer[];
  /** Max retries on blockhash expiry (default 2). 0 also means one send only: no re-send after a rate limit. */
  maxRetries?: number;
  /** Optional callback for confirmation progress (elapsed time in ms) */
  onProgress?: (elapsedMs: number) => void;
  /**
   * Stops a tx that has NOT been signed yet: checked at entry (before anything is built or signed)
   * and before a blockhash retry. A tx already broadcast is always followed to confirmation.
   */
  abortSignal?: AbortSignal;
  /**
   * Skip preflight simulation on the RPC node. Use as a fallback when wallet
   * middleware (e.g. Blowfish/Lighthouse) injects assertion instructions that
   * fail during simulation but may succeed on-chain once the middleware is
   * addressed. Default: false.
   */
  skipPreflight?: boolean;
  /**
   * Finish the simulation BEFORE the wallet prompt, and also when `signers`
   * are present (simulation uses sigVerify:false, so missing keypair
   * signatures don't matter). Default false, which keeps the latency-optimised
   * ordering where the popup and the simulation overlap on devnet.
   *
   * Use it when a revert is plausible: with the overlapped ordering the wallet
   * simulates first and shows the user its own generic "this transaction may
   * fail" warning, and our decoded explanation only arrives after they have
   * already been asked to sign. The create-market wizard sets it on every step.
   */
  simulateBeforeSign?: boolean;
  /**
   * P0b client self-heal (lib/self-heal.ts). When set, sendTx reads this
   * market (overlapped with the blockhash fetch) and, only if the user's
   * transaction would revert Custom(19)/Custom(21) because of a lapsed backing
   * bucket or a ResetPending side, prepends the permissionless repairs
   * (ExpireBackingBucket 89 / FinalizeResetSide 45) to THIS transaction.
   * Steady state (nothing to repair) costs one overlapped account read.
   */
  selfHeal?: {
    programId: PublicKey;
    market: PublicKey;
    /** UX WP-2: repair a lagging engine clock with catch-up cranks of this LP (null = bound vault LP). */
    catchUp?: { portfolio: PublicKey | null; oracleTail?: AccountMeta[] };
  };
  /** Test/diagnostic hook: receives the self-heal decision once per sendTx. */
  onSelfHeal?: (result: SelfHealResult) => void;
  /**
   * P3-L2 self-repair (lib/limits/vault-lp-repair.ts): on a vault-owned-LP market, when
   * the user's Earn tx would revert VaultLpValuationStale, prepend the permissionless
   * crank of the vault LP into THIS tx. Planned after the P0b self-heal, on every attempt.
   */
  vaultLpRepair?: { programId: PublicKey; market: PublicKey; oracleTail?: AccountMeta[] };
  /**
   * Size the ComputeBudget limit from a simulation of THIS instruction list (after any
   * self-heal / vault-LP repair): consumed + margin, clamped to `cap` (lib/compute-budget.ts).
   * When set, `computeUnits` is ignored. Trades, closes and batches use it (P1: CPI trades
   * need ~13k more CU; a single-leg batch on asset 1 needs 216k > the 200k default).
   */
  computeUnitsFromSim?: CuSizing;
  /**
   * Runs on every attempt immediately before the wallet is asked to sign (after planning, the CU simulation and any wait). Throwing refuses
   * the order with nothing signed (the busy-side fee guard, lib/v22/fresh-busy-fee.ts).
   */
  preSignCheck?: () => Promise<void>;
  /** The test run of these very `instructions`, made a moment ago (testAhead): with `computeUnitsFromSim` the first attempt takes it instead of one of its own, while it is young (TESTED_MS). */
  tested?: TestedAhead;
  /** Somebody waits for the next step: the status of the sent transaction is asked every QUICK_GAP_MS at first, without waiting for the answer before. Called at each of those looks, for what can be read beside them. */
  quick?: () => void;
  /** Test/diagnostic hook: the limit sendTx set and the consumed CU it was sized from. */
  onComputeUnits?: (r: { limit: number; consumed: number | null }) => void;
  onVaultLpRepair?: (result: VaultLpRepairResult) => void;
  /** Test/diagnostic hook: the senior-draw repair's outcome (runs whenever vaultLpRepair is set). */
  onSeniorDrawRepair?: (result: SeniorDrawRepairResult) => void;
}

/**
 * UX WP-1 (SH-1): a simulation refused the transaction, so the wallet was NOT opened.
 * Carries what the message resolver (lib/limits/user-message.ts) needs; the message keeps
 * the historic "Transaction simulation failed: …" prefix so older string classifiers work.
 */
export class SimulationRefusal extends Error {
  readonly err: unknown;
  readonly logs: string[];
  /** Custom program error code, when the refusal is one. */
  readonly code: number | null;
  /** Index of the failing instruction in the simulated list, when known. */
  readonly instructionIndex: number | null;
  /** Program id of the failing instruction (from the list, else the "Program X failed" log). */
  readonly programId: string | null;
  /** Program and first data byte of the failing TOP-LEVEL instruction (not the innermost callee), when it is in the simulated list. */
  readonly failingInstructionProgram: string | null;
  readonly failingInstructionTag: number | null;
  constructor(err: unknown, logs: readonly string[] = [], instructions: readonly TransactionInstruction[] = []) {
    const failing = logs.filter((l) => l.includes("Error") || l.includes("failed") || l.includes("Program log:")).slice(-3).join("\n");
    super(`Transaction simulation failed: ${safeStringify(err)}` + (failing ? `\n${failing}` : ""));
    this.name = "SimulationRefusal";
    this.err = err;
    this.logs = [...logs];
    const ie = (err as { InstructionError?: unknown } | null)?.InstructionError;
    let index: number | null = null;
    let code: number | null = null;
    if (Array.isArray(ie) && typeof ie[0] === "number") {
      index = ie[0];
      const inner = ie[1] as { Custom?: unknown } | null;
      if (inner && typeof inner === "object" && typeof inner.Custom === "number") code = inner.Custom;
    }
    this.code = code;
    this.instructionIndex = index;
    // The INNERMOST failing program owns the code (a CPI failure is logged by the callee
    // first): take the first "Program X failed" log line, else the failing instruction.
    let pid: string | null = null;
    for (const l of logs) {
      const m = /^Program (\w{32,44}) failed/.exec(l);
      if (m) { pid = m[1]; break; }
    }
    if (!pid && index !== null && instructions[index]) pid = instructions[index].programId.toBase58();
    this.programId = pid;
    const top = index !== null ? instructions[index] : undefined;
    this.failingInstructionProgram = top ? top.programId.toBase58() : null;
    this.failingInstructionTag = top ? top.data[0] ?? null : null;
  }
}

export interface GateSimulation {
  consumed: number | null;
  err: unknown;
  logs: string[];
  /** The simulation RPC itself failed: no verdict (never a refusal). */
  rpcFailed: boolean;
  /** The slot the node ran it at, when it says one. */
  slot?: number;
  /** The exact list simulated (compute-budget prefix included), for refusal attribution. */
  simulated: TransactionInstruction[];
}

/**
 * Simulate `instructions` under the full heap frame and the maximum CU limit (sigVerify off,
 * blockhash replaced). One RPC gives both the CU sizing and the pre-sign verdict (SH-1).
 */
export async function simulateForGate(
  connection: Connection,
  feePayer: PublicKey,
  instructions: TransactionInstruction[],
): Promise<GateSimulation> {
  const simulated = [
    ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_TX_COMPUTE_UNITS }),
    ...instructions,
  ];
  try {
    const tx = new Transaction();
    for (const ix of simulated) tx.add(ix);
    tx.feePayer = feePayer;
    tx.recentBlockhash = "11111111111111111111111111111111"; // placeholder; replaceRecentBlockhash
    const sim = await connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
      replaceRecentBlockhash: true,
      sigVerify: false,
      commitment: "confirmed",
    });
    const u = sim.value.unitsConsumed;
    return {
      consumed: !sim.value.err && typeof u === "number" && u > 0 ? u : null,
      err: sim.value.err ?? null,
      logs: sim.value.logs ?? [],
      rpcFailed: false,
      slot: sim.context?.slot,
      simulated,
    };
  } catch {
    return { consumed: null, err: null, logs: [], rpcFailed: true, simulated };
  }
}

/** how long a test run that was made ahead stands for the one that a send makes before the wallet opens. The node runs the signed transaction once more before it takes it (preflight) */
export const TESTED_MS = 10_000;
/** a green test run and the payer's SOL, asked together. `of`: the very list that was run; `at`: from before the first question */
export interface TestedAhead { readonly of: readonly TransactionInstruction[]; readonly at: number; readonly gate: GateSimulation; readonly balance: number }
/**
 * What sendTx asks the node before it opens the wallet, asked ahead of the press: the test run, the payer's SOL, a blockhash and the fee (those two into the caches that sendTx reads).
 * Null when the run was refused or any of it got no answer: the press then asks for itself, and its refusal is the one that is told.
 */
export async function testAhead(connection: Connection, feePayer: PublicKey, instructions: TransactionInstruction[]): Promise<TestedAhead | null> {
  const at = Date.now();
  try {
    const [gate, balance] = await Promise.all([simulateForGate(connection, feePayer, instructions), askPayerBalance(connection, feePayer)(), getFreshBlockhash(connection, true, "testAhead"), getPriorityFee(connection)]);
    return gate.err || gate.rpcFailed ? null : { of: instructions, at, gate, balance };
  } catch { return null; }
}

/**
 * Units consumed by `instructions` under the full heap frame and the maximum CU limit
 * (sigVerify off, blockhash replaced). null when the simulation errors or the RPC fails:
 * the caller then uses its cap, and sendTx's own simulation surfaces the real error.
 */
export async function simulateConsumedUnits(
  connection: Connection,
  feePayer: PublicKey,
  instructions: TransactionInstruction[],
): Promise<number | null> {
  return (await simulateForGate(connection, feePayer, instructions)).consumed;
}

/**
 * Simulate `tx` (unsigned or partially signed) and throw a SimulationRefusal ("Transaction
 * simulation failed: …", carrying the program error and the failing log lines) if it would
 * revert. RPC errors during the simulation itself are logged and do NOT throw — the
 * broadcast's own preflight still guards the send.
 */
export async function presimulateOrThrow(
  connection: Connection,
  tx: Transaction,
): Promise<void> {
  try {
    const simTx = new VersionedTransaction(tx.compileMessage());
    const simResult = await connection.simulateTransaction(simTx, {
      replaceRecentBlockhash: true,
      sigVerify: false,
      commitment: "confirmed",
    });
    if (simResult.value.err) {
      throw new SimulationRefusal(simResult.value.err, simResult.value.logs ?? [], tx.instructions);
    }
  } catch (simError) {
    if (simError instanceof SimulationRefusal) throw simError;
    console.warn("[presimulateOrThrow] simulation RPC failed (non-blocking):", simError);
  }
}

const POLL_INTERVAL_MS = 2000;
/** How long pollConfirmation waits before "may still land" (a test seam, like AMBIGUOUS_OUTCOME_WAIT). */
export const CONFIRMATION_POLL = { maxMs: 90_000 };
/**
 * Hard ceiling on the client priority price, micro-lamports per CU (A-1, security review 2026-10-05).
 * `NEXT_PUBLIC_PRIORITY_FEE` is client-visible config and was the only bound (the 10x spike cap scaled with
 * it), so a mistyped value could make every user tx overpay. This constant applies whatever the env says:
 * at the 1.4M CU maximum it is 1,400,000 lamports (0.0014 SOL) per tx, below the v1 encoder's own
 * MAX_PRIORITY_FEE_LAMPORTS (0.01 SOL), which backs it up on the v1 path.
 */
export const PRIORITY_FEE_MAX_MICRO_LAMPORTS = 1_000_000;
const PRIORITY_FEE_DEFAULT = 100_000;

/** Clamp a priority price to [0, PRIORITY_FEE_MAX_MICRO_LAMPORTS]; non-finite/negative -> `fallback`. */
export function clampPriorityFee(raw: number, fallback: number = PRIORITY_FEE_DEFAULT): number {
  const v = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : fallback;
  return Math.min(v, PRIORITY_FEE_MAX_MICRO_LAMPORTS);
}

const PRIORITY_FEE_FALLBACK = clampPriorityFee(Number(process.env.NEXT_PUBLIC_PRIORITY_FEE ?? PRIORITY_FEE_DEFAULT));

/** The (clamped) fallback price; also what a send RETRY uses instead of a fresh estimate. */
export function priorityFeeFallback(): number {
  return PRIORITY_FEE_FALLBACK;
}

/** How long a fetched priority fee stays reusable. Fee conditions move on
 *  the order of minutes, not milliseconds — paying a full RPC round-trip for
 *  a fresh 75th-percentile on EVERY submit added user-visible latency between
 *  the confirm click and the wallet popup for no pricing benefit. */
const PRIORITY_FEE_CACHE_MS = 45_000;
let cachedPriorityFee: { fee: number; ts: number } | null = null;

function pushTxErrorString(out: string[], value: unknown) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed) out.push(trimmed);
}

/** Only log lines carrying a failure signal belong in a thrown message —
 *  success/invoke noise ("Program X invoke [1]", "Program X success",
 *  "Program log: Instruction: Trade") drowns the failing line AND creates
 *  false positives in downstream substring classifiers (e.g. a PASSING
 *  Lighthouse assertion's invoke line must not trigger the wallet-security
 *  message, and a successful Tokenkeg CPI line must not route an unrelated
 *  engine error to "insufficient token balance"). */
const TX_ERROR_LOG_LINE_RE =
  /error|failed|failure|panicked|insufficient|exceeded|denied|custom program error/i;
/** Hard cap on log lines admitted into a thrown message. */
const TX_ERROR_LOG_LINE_CAP = 12;

/** Keep only failure-relevant log lines (order preserved, capped). */
function filterTxErrorLogLines(lines: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = (typeof raw === "string" ? raw : String(raw)).trim();
    if (!line || !TX_ERROR_LOG_LINE_RE.test(line)) continue;
    out.push(line);
    if (out.length >= TX_ERROR_LOG_LINE_CAP) break;
  }
  return out;
}

function pushTxErrorLogs(out: string[], value: unknown) {
  if (!Array.isArray(value)) return;
  for (const line of filterTxErrorLogLines(value)) {
    out.push(line);
  }
}

export function extractTxErrorMessage(error: unknown): string {
  const out: string[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown, depth = 0) => {
    if (value == null || depth > 4) return;

    if (typeof value === "string") {
      pushTxErrorString(out, value);
      return;
    }

    if (typeof value !== "object") {
      pushTxErrorString(out, String(value));
      return;
    }

    if (seen.has(value)) return;
    seen.add(value);

    if (value instanceof Error) {
      pushTxErrorString(out, value.message);
    }

    const record = value as Record<string, unknown>;
    pushTxErrorString(out, record.message);
    pushTxErrorString(out, record.transactionMessage);
    pushTxErrorLogs(out, record.logs);
    pushTxErrorLogs(out, record.transactionLogs);

    visit(record.cause, depth + 1);
    visit(record.error, depth + 1);
    visit(record.err, depth + 1);
  };

  visit(error);

  const unique = Array.from(new Set(out));
  return unique.length > 0 ? unique.join("\n") : "Unexpected error";
}

/**
 * True only when the extracted message carries an actual Lighthouse FAILURE
 * signal:
 *  - a line with exactly error code 0x1900 (Anchor ConstraintAddress — the
 *    code Lighthouse assertions fail with), or
 *  - a line naming Lighthouse alongside a failure word, or
 *  - a line where the Lighthouse program id itself appears with a failure word.
 *
 * Mere PRESENCE of the Lighthouse program id anywhere in the message is not
 * enough: nested transaction logs legitimately contain "Program L2TExM…
 * invoke"/"success" lines for PASSING assertions, and attributing an unrelated
 * program failure to "wallet security" would hide the real error.
 */
function isLighthouseFailureMessage(msg: string): boolean {
  for (const rawLine of msg.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    // \b keeps 0x1900 from matching longer codes (e.g. 0x19001).
    if (/custom program error:\s*0x1900\b/i.test(line)) return true;
    if (/Lighthouse/i.test(line) && /error|failed|failure|blocked|denied/i.test(line)) return true;
    if (line.includes(LIGHTHOUSE_PROGRAM_ID) && /error|failed|failure/i.test(line)) return true;
  }
  return false;
}

/**
 * Final thrown message for a failed sendRawTransaction: the filtered extract
 * of everything already on the error object, plus — for SendTransactionError,
 * whose logs the error object may carry — any failure-relevant
 * log lines the extract didn't already surface. Line-wise deduped so the
 * message carries ONE copy of each failing log line (previously the same
 * failing lines could appear up to three times: embedded in web3.js's own
 * message, again via the error's log array, and a third time via a manual
 * "relevant logs" append).
 */
function buildSendErrorMessage(sendErr: unknown): string {
  // No network call here: the outcome of a refused send is known, and an extra read (web3.js getLogs() = getTransaction) under a rate-limited RPC held the answer for 35-65 s (council lpe1222-r4 G2).
  const sendMsg = extractTxErrorMessage(sendErr);
  if (!(sendErr instanceof SendTransactionError)) return sendMsg;
  const logs = (sendErr as { logs?: unknown }).logs; // whatever the error already carries
  if (Array.isArray(logs) && logs.length > 0) {
    const seen = new Set(sendMsg.split("\n").map((l) => l.trim()));
    const fresh = filterTxErrorLogLines(logs.map(String)).filter((l) => !seen.has(l));
    if (fresh.length > 0) return `${sendMsg}\n${fresh.join("\n")}`;
  }
  return sendMsg;
}

/** JSON.stringify that survives BigInt fields in RPC/sim errors (#3924). */
function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  } catch {
    return String(v);
  }
}

/** Monotonic ms immune to wall-clock steps (#3924); falls back to Date.now when unavailable. */
function monotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

/**
 * Get dynamic priority fee based on recent network conditions.
 * Cached for PRIORITY_FEE_CACHE_MS; falls back to hardcoded value if the RPC
 * call fails.
 */
export async function getPriorityFee(connection: Connection): Promise<number> {
  if (cachedPriorityFee && isFreshAge(cachedPriorityFee.ts, PRIORITY_FEE_CACHE_MS)) {
    return cachedPriorityFee.fee;
  }
  // Clamp at the boundary so no caller (legacy price or v1 total) ever sees more than the ceiling.
  const fee = clampPriorityFee(await fetchPriorityFee(connection));
  cachedPriorityFee = { fee, ts: Date.now() };
  return fee;
}

async function fetchPriorityFee(connection: Connection): Promise<number> {
  try {
    const fees = await connection.getRecentPrioritizationFees();
    
    if (!fees || fees.length === 0) {
      return PRIORITY_FEE_FALLBACK;
    }
    
    // Use 75th percentile of recent fees for better reliability
    const sorted = fees.map((f) => f.prioritizationFee).sort((a, b) => a - b);
    const p75Index = Math.floor(sorted.length * 0.75);
    const dynamicFee = sorted[p75Index] || 0;
    
    // Use dynamic fee if it's reasonable, otherwise fall back
    // Cap at 10x fallback to prevent massive spikes
    if (dynamicFee > 0) {
      return Math.min(dynamicFee, PRIORITY_FEE_FALLBACK * 10);
    }
    return PRIORITY_FEE_FALLBACK;
  } catch (error) {
    console.warn("[getPriorityFee] Failed to fetch dynamic fees, using fallback:", error);
    return PRIORITY_FEE_FALLBACK;
  }
}

// ============================================================================
// Clock drift detection
// ============================================================================

/** Maximum acceptable clock drift in seconds before warning */
const MAX_CLOCK_DRIFT_SECONDS = 30;
/** How often to re-check clock drift (ms) */
const CLOCK_DRIFT_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
let lastClockDriftCheckMs = 0;
let cachedClockDriftSeconds = 0;

/**
 * Detect clock drift between the client machine and the Solana cluster.
 * Large drift causes signature verification failures and blockhash expiry
 * because the wallet signs with a timestamp that the cluster considers stale.
 */
async function checkClockDrift(connection: Connection): Promise<void> {
  const now = Date.now();
  if (now - lastClockDriftCheckMs < CLOCK_DRIFT_CHECK_INTERVAL_MS) return;
  lastClockDriftCheckMs = now;

  try {
    const beforeMs = Date.now();
    const slot = await connection.getSlot("confirmed");
    const blockTime = await connection.getBlockTime(slot);
    const afterMs = Date.now();

    if (blockTime === null) return; // Some RPC providers don't support getBlockTime

    // Estimate the one-way latency and use midpoint
    const rttMs = afterMs - beforeMs;
    const clientTimeSec = Math.floor((beforeMs + rttMs / 2) / 1000);
    const driftSeconds = Math.abs(clientTimeSec - blockTime);
    cachedClockDriftSeconds = driftSeconds;

    if (driftSeconds > MAX_CLOCK_DRIFT_SECONDS) {
      console.warn(
        `[sendTx] Clock drift detected: ${driftSeconds}s between your machine and Solana cluster. ` +
        `This may cause signature verification failures. Please sync your system clock.`
      );
    }
  } catch {
    // Non-critical — don't block transactions if drift check fails
  }
}

/**
 * Get a user-facing clock drift warning message, or null if drift is acceptable.
 */
export function getClockDriftWarning(): string | null {
  if (cachedClockDriftSeconds > MAX_CLOCK_DRIFT_SECONDS) {
    return (
      `Your system clock is ${cachedClockDriftSeconds}s out of sync with the Solana network. ` +
      `This can cause transaction failures. Please sync your system clock ` +
      `(Settings → Date & Time → Set Automatically).`
    );
  }
  return null;
}

// ============================================================================
// Blockhash cache + tx-landing prewarm
// ============================================================================

/** How long a fetched blockhash is reused for NEW submissions. Blockhashes
 *  stay valid for ~60-90s (150 slots) on-chain; reusing one that is ≤20s old
 *  is completely safe and removes an entire RPC round-trip from the
 *  confirm-click → wallet-popup critical path. Retries always force-refresh
 *  (a stale blockhash is a plausible cause of the failure being retried). */
const BLOCKHASH_FRESH_MS = 20_000;
let cachedBlockhash: { blockhash: string; ts: number; lastValidBlockHeight: number } | null = null;

export async function getFreshBlockhash(connection: Connection, forceFresh = false, path = "getFreshBlockhash"): Promise<string> {
  // v2.2 QA NB-2: never a blockhash from a non-devnet connection, and never a reused one (always fetched now).
  await assertDevnetConnection(connection);
  if (isDevnetV22Enabled()) forceFresh = true;
  if (!forceFresh && cachedBlockhash && isFreshAge(cachedBlockhash.ts, BLOCKHASH_FRESH_MS)) {
    return cachedBlockhash.blockhash;
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const ts = Date.now();
  cachedBlockhash = { blockhash, ts, lastValidBlockHeight };
  noteBlockhash(blockhash, path, connection, ts, { commitment: "confirmed", lastValidBlockHeight });
  return blockhash;
}

// Replay guard. A blockhash is reused for up to BLOCKHASH_FRESH_MS and a slot lasts ~400 ms, so a second send of the SAME instructions
// (the default "Buy 1" pressed twice, a retried deposit of the same amount) can be byte-identical to a transaction that already landed.
// The cluster then answers AlreadyProcessed, the send path read that as "may have broadcast", confirmed the FIRST signature and
// reported success: the second order silently never happened. A message that already landed therefore takes a different blockhash.
// Lean engine only (NEXT_PUBLIC_PERCOLATOR_ENGINE=lean): with the env unset the existing app's send path is byte-for-byte what it was.
const LANDED_TTL_MS = 120_000;
const landedMessages = new Map<string, number>();
const messageKey = (tx: Transaction): string | null => { try { return Buffer.from(tx.serializeMessage()).toString("base64"); } catch { return null; } };
export const __resetLandedForTest = (): void => landedMessages.clear();
/** call once a transaction is confirmed */
export function rememberLanded(tx: Transaction, now: number = Date.now()): void {
  if (!isLeanEngine()) return;
  const k = messageKey(tx); if (!k) return;
  for (const [key, t] of landedMessages) if (now - t > LANDED_TTL_MS) landedMessages.delete(key);
  landedMessages.set(k, now);
}
/** call before the wallet is asked to sign: when this exact message already landed, fetch blockhashes until one differs (bounded) */
export async function freshenIfDuplicateOfLanded(
  connection: Connection, tx: Transaction, o: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  if (!isLeanEngine()) return;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < (o.attempts ?? 12); i++) {
    const k = messageKey(tx);
    if (!k || !landedMessages.has(k)) return;
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    // the newer one may be that of an equal press as well: asked again before it goes to the wallet
    if (blockhash !== tx.recentBlockhash) { tx.recentBlockhash = blockhash; noteBlockhash(blockhash, "replay guard", connection, Date.now()); continue; }
    await sleep(250);
  }
  // with the same bytes the network would answer for the earlier one, and this press would read as done
  const k = messageKey(tx); if (k && landedMessages.has(k)) throw markNotBroadcast(new Error("The network has not moved on since your last press, so nothing was sent. Press again in a moment."));
}

/** NB-2 (round f): a blockhash fetched more than this long before the wallet opens is replaced right before the request. */
export const HANDOFF_BLOCKHASH_MAX_AGE_MS = 5_000;
/**
 * v2.2: the wallet must be handed a blockhash fetched moments ago. sendTx fetches it at the START of an attempt, then plans
 * (self-heal, fee, balance) and simulates; on a busy path that is seconds. Re-fetch (confirmed) right before the request when
 * it has aged. Nothing is signed yet, so changing it is safe; the simulation does not depend on it.
 */
export async function refreshBlockhashBeforeHandoff(connection: Connection, tx: { recentBlockhash?: string }, now: number = Date.now()): Promise<boolean> {
  if (!isDevnetV22Enabled()) return false;
  const c = cachedBlockhash;
  if (c && tx.recentBlockhash === c.blockhash && now - c.ts >= 0 && now - c.ts <= HANDOFF_BLOCKHASH_MAX_AGE_MS) return false;
  tx.recentBlockhash = await getFreshBlockhash(connection, true, "sendTx hand-off refresh");
  return true;
}

/**
 * Prewarm every cache the tx-submission path reads, so that by the time the
 * user clicks the final confirm button, sendTx reaches the wallet popup with
 * ZERO blocking RPC round-trips of its own. Call this the moment intent is
 * clear — e.g. when a trade/close confirmation modal OPENS (the seconds the
 * user spends reading it are free prefetch time). Fire-and-forget safe:
 * every branch swallows its own errors; sendTx falls back to fetching live.
 */
export function prewarmTxLanding(connection: Connection): void {
  void checkClockDrift(connection).catch(() => {});
  void getPriorityFee(connection).catch(() => {});
  // perf-1208 council r1 (LOW): on v22 getFreshBlockhash always fetches fresh (it ignores the cache), so a
  // prewarmed blockhash would never be used; skip that extra getLatestBlockhash there.
  if (!isDevnetV22Enabled()) void getFreshBlockhash(connection).catch(() => {});
}

// ============================================================================
// Fee estimation
// ============================================================================

/** Base transaction fee per signature (lamports) */
const BASE_TX_FEE_LAMPORTS = 5000;

export interface FeeEstimate {
  /** Base fee in lamports (5000 per signature) */
  baseFee: number;
  /** Priority fee in lamports */
  priorityFee: number;
  /** Total estimated cost in lamports */
  total: number;
  /** Total estimated cost in SOL */
  totalSol: number;
}

/**
 * Estimate total transaction fees before sending.
 * Accounts for: base tx fee, compute unit price (priority fee), and number of signers.
 */
export function estimateFees(
  computeUnits: number,
  priorityFeeMicroLamports: number,
  numSignatures: number = 1,
): FeeEstimate {
  const baseFee = BASE_TX_FEE_LAMPORTS * numSignatures;
  // Priority fee: (computeUnits × microLamports) / 1_000_000
  const priorityFee = Math.ceil((computeUnits * priorityFeeMicroLamports) / 1_000_000);
  const total = baseFee + priorityFee;
  return {
    baseFee,
    priorityFee,
    total,
    totalSol: total / 1e9,
  };
}

/**
 * The payer's SOL as the node states it, asked in this one place: only a warning before sending rests on it. Asked now, looked at when the caller calls what comes back:
 * an answer that is in by then counts, and one that is not is waited for until ANSWER_MS after the question and no longer.
 * `since`: from a state that is no older than this slot. It is also another question than the one without it: the app's RPC proxy repeats the answer to the same question for a second.
 */
function askPayerBalance(connection: Connection, payer: PublicKey, since?: number): () => Promise<number> {
  const said = (async () => connection.getBalance(payer, since === undefined ? undefined : { commitment: "confirmed", minContextSlot: since }))();
  const inTime = within(said, ANSWER_MS);
  inTime.catch(() => {});
  return () => Promise.race([said, inTime]); // the order matters: of two that are settled already, the first wins
}

/** how long a node that has not reached the slot yet is given before it is asked the second and last time */
const NEXT_SLOT_MS = 400;
/** the second question, the retry included, has one ANSWER_MS */
const askPayerBalanceSince = (connection: Connection, payer: PublicKey, since: number): Promise<number> => {
  const ask = () => askPayerBalance(connection, payer, since)();
  return within(ask().catch(async (e: unknown) => {
    if (!/minimum context slot/i.test(String(e))) throw e;
    await new Promise((r) => setTimeout(r, NEXT_SLOT_MS));
    return ask();
  }), ANSWER_MS);
};

/** what a test run says when the payer is short of SOL: for the fee, for a transfer or for the rent of a new account */
const SHORT_OF_SOL = /insufficient lamports|AccountNotFound|InsufficientFundsFor(?:Fee|Rent)/;

/** a balance that was asked for beside the test run, and what holds for asking once more */
type EarlyBalance = {
  asked: () => Promise<number>;
  /** the slot of the test run: a second answer is no older than that (0 where the node named none) */
  since: number;
  /** ask once more also when the first question got no answer */
  retryUnread?: boolean;
};

/**
 * Check that the user has enough SOL to cover transaction fees — and, for
 * flows that create an on-chain account (BUG 17), the rent-exemption lamports
 * that account's CreateAccount instruction will move out of the payer.
 * Throws an informative error if the balance is insufficient.
 */
async function checkSufficientBalance(
  connection: Connection,
  payer: PublicKey,
  feeEstimate: FeeEstimate,
  accountCreationLamports: number = 0,
  /** the payer's balance where it was asked for already. SOL can arrive while the test run is out: before it is called too little, it is asked once more */
  early?: EarlyBalance,
): Promise<number | undefined> {
  try {
    // Add 10% buffer for potential fee fluctuations, plus the exact rent this
    // tx will pay to create an account (0 for a plain trade — never over-charge
    // it), plus MIN_SOL_BALANCE_LAMPORTS as extra headroom on ONLY the
    // account-creation flows (so the wallet doesn't land back below
    // rent-exemption immediately after paying it).
    const requiredWithBuffer =
      Math.ceil(feeEstimate.total * 1.1) +
      accountCreationLamports +
      (accountCreationLamports > 0 ? MIN_SOL_BALANCE_LAMPORTS : 0);

    let balance: number;
    if (!early) balance = await askPayerBalance(connection, payer)();
    else {
      const first = await early.asked().catch((e: unknown) => { if (!early.retryUnread) throw e; return undefined; });
      balance = first !== undefined && !(first < requiredWithBuffer)
        ? first
        : await askPayerBalanceSince(connection, payer, early.since).catch((e: unknown) => { if (first === undefined) throw e; return first; });
    }

    if (balance < requiredWithBuffer) {
      const balanceSol = (balance / 1e9).toFixed(6);
      const requiredSol = (requiredWithBuffer / 1e9).toFixed(6);
      const rentNote =
        accountCreationLamports > 0
          ? ` + ~${(accountCreationLamports / 1e9).toFixed(6)} SOL account rent`
          : "";
      throw new Error(
        `Insufficient SOL for transaction fees${accountCreationLamports > 0 ? " and account rent" : ""}. ` +
        `Balance: ${balanceSol} SOL, Required: ~${requiredSol} SOL ` +
        `(base fee: ${feeEstimate.baseFee} lamports + priority fee: ${feeEstimate.priorityFee} lamports${rentNote}). ` +
        `Please add at least ${((requiredWithBuffer - balance) / 1e9).toFixed(6)} SOL to your wallet.`
      );
    }
    return balance;
  } catch (e) {
    // Rethrow our own insufficient balance error
    if (e instanceof Error && e.message.includes("Insufficient SOL")) throw e;
    // Otherwise log and don't block — balance check is advisory
    console.warn("[checkSufficientBalance] Failed to check balance:", e);
  }
}

/** Cap on the one last status read after the poll deadline (fresh council 1). */
export const POST_DEADLINE_READ_MS = 4_000;

/**
 * Poll getSignatureStatuses until confirmed or timeout.
 * More reliable than confirmTransaction which can falsely report expiry.
 *
 * perf-1208 council r1 (MED): the WebSocket push may come from a different provider than the HTTP reads
 * (browser: /api/rpc for reads, a separate WS endpoint for subscriptions). A pushed "confirmed" WITHOUT an
 * error therefore never declares success by itself: it wakes the loop, which immediately asks THIS
 * connection's getSignatureStatuses (the read RPC the follow-up fill check uses) and returns only when that
 * reports confirmed / finalized. Otherwise the poll continues as before. Council r2 + owner product call
 * (8 Dec 22:03 London): a pushed on-chain ERROR is treated the same way, a hint only; "Transaction failed" is
 * thrown only when THIS connection's getSignatureStatuses reports the error. A push that lands at the 90 s
 * deadline gets one last status read after the loop.
 * 
 * @param onProgress - Optional callback for progress updates (elapsed time in ms)
 * @param abortSignal - Optional AbortSignal to cancel polling. Only confirmSignatureByPolling (the
 *   devnet airdrop) passes one: sendTx and broadcastSignedTx never do, since their tx is already
 *   broadcast and a cancelled poll cannot stop it.
 */
/** the slots of the last transactions that a status read here called confirmed: who needs the slot next does not ask the same node the same thing again */
const landedSlots = new Map<string, number>();
const noteLandedSlot = (signature: string, slot: unknown): void => {
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot <= 0) return;
  landedSlots.set(signature, slot);
  if (landedSlots.size > 20) landedSlots.delete(landedSlots.keys().next().value as string);
};
export const landedSlot = (signature: string): number | undefined => landedSlots.get(signature);

/** a transaction is in a block after half a second to a second and a half: so long it is looked for this often, then as everywhere else */
export const QUICK_GAP_MS = 150, QUICK_FOR_MS = 2_500;
/** The first answer that decides: confirmed (or finalized), or failed on chain. Null: none of these looks brought one, and the caller goes on asking in its own way */
function quickLooks(connection: Connection, signature: string, beside: () => void): Promise<{ err: unknown; slot: number } | null> {
  return new Promise((ok) => {
    const start = monotonicNow(); let out = 0, over = false, timer: ReturnType<typeof setTimeout> | undefined;
    const end = (v: { err: unknown; slot: number } | null) => { if (over) return; over = true; clearTimeout(timer); ok(v); };
    const look = () => {
      if (monotonicNow() - start >= QUICK_FOR_MS) return end(null); // an answer that is still out is not waited for
      if (out < 6) { // a node that is silent is not asked without end
        out++; beside();
        connection.getSignatureStatuses([signature], { searchTransactionHistory: false }).then(({ value: [s] }) => { if (s && (s.err || s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) end({ err: s.err, slot: s.slot }); }).catch(() => {}).finally(() => { out--; });
      }
      timer = setTimeout(look, QUICK_GAP_MS);
    };
    look();
  });
}

export async function pollConfirmation(
  connection: Connection,
  signature: string,
  onProgress?: (elapsedMs: number) => void,
  abortSignal?: AbortSignal,
  /** see SendTxParams.quick */
  quick?: () => void,
): Promise<void> {
  if (quick) {
    const seen = await quickLooks(connection, signature, quick);
    if (seen?.err) { const failed = new Error(`Transaction failed: ${safeStringify(seen.err)}`); throw resentOrUnclear.has(signature) ? markRefusedAfterSigning(failed) : failed; } // as in the loop below
    if (seen) { noteLandedSlot(signature, seen.slot); return; }
  }
  const start = monotonicNow();
  let pollCount = 0;

  // perf-1208 click-to-send: the WebSocket push (signatureSubscribe, "confirmed") races the status poll
  // below, so a landed tx is checked the moment the WS knows, not on the next 350 ms poll. The poll stays
  // as the fallback (no WS, dropped socket) and is unchanged; both success and failure always come from the
  // status read on this connection.
  let pushed: { err: unknown } | null = null;
  let wake: (() => void) | null = null;
  let subId: number | null = null;
  let pushSeenAtPoll = 0; // pollCount at which the push arrived (0 = no push yet)
  try {
    // Lean build without a dedicated WS key: the only socket is the public devnet one, which refuses with 429 and logs a console error per
    // try. The status poll below is the source of truth anyway (the push is a hint only), so do not open it.
    if (isLeanEngine() && !(process.env.NEXT_PUBLIC_HELIUS_WS_API_KEY ?? "").trim()) throw new Error("no ws");
    subId = connection.onSignature(
      signature,
      (res) => {
        subId = null; // a signature subscription ends itself after its one notification
        if (pushed) return; // one notification per subscription; a flood from a hostile socket changes nothing
        pushed = { err: res.err };
        pushSeenAtPoll = pollCount || 1;
        wake?.();
      },
      "confirmed",
    );
  } catch {
    subId = null; // no WS on this connection: poll only
  }
  try {
  while (monotonicNow() - start < CONFIRMATION_POLL.maxMs) {
    // Council r2 (LOW) + owner product call (8 Dec 22:03 London): a push of EITHER kind, success or on-chain
    // error, is only a hint from a possibly different WS provider. It wakes the loop; the outcome (success or
    // "Transaction failed") is decided only by this connection's getSignatureStatuses, the read RPC the
    // follow-up fill check uses. If the read RPC never agrees, the poll continues to its normal timeout.
    // Check if aborted
    if (abortSignal?.aborted) {
      throw new Error("Transaction confirmation cancelled by user. Note: transaction may still land on-chain.");
    }
    
    pollCount++;
    let statusUnknown = true; // false once this connection answered with a status for the signature
    const elapsed = monotonicNow() - start;
    
    // Report progress
    if (onProgress) {
      onProgress(elapsed);
    }
    
    try {
      const resp = await connection.getSignatureStatuses([signature], {
        searchTransactionHistory: pollCount > 5,
      });
      const status = resp.value[0];

      if (status) {
        statusUnknown = false;
        if (status.err) {
          const failed = new Error(`Transaction failed: ${safeStringify(status.err)}`);
          throw resentOrUnclear.has(signature) ? markRefusedAfterSigning(failed) : failed; // THE RULE (notTaken): keeps its reason, but no loop repeats it
        }
        if (
          status.confirmationStatus === "confirmed" ||
          status.confirmationStatus === "finalized"
        ) {
          noteLandedSlot(signature, status.slot);
          return; // Success!
        }
      }
    } catch (e) {
      // If it's our own "Transaction failed" error, rethrow
      if (e instanceof Error && e.message.startsWith("Transaction failed:")) throw e;
      // Otherwise RPC hiccup — keep polling
    }

    // Adaptive cadence: a tx typically confirms within 1-2 slots (~0.4-0.8s),
    // so a flat 2s interval made the USER wait ~+1.2s on average purely for
    // the confirmation FEEDBACK after the chain was already done. Poll fast
    // while confirmation is imminent, then back off — worst case this adds a
    // handful of extra getSignatureStatuses calls (cheap, unbatched) in the
    // first seconds; the common case exits after 2-3 fast polls.
    const elapsedNow = monotonicNow() - start;
    const interval =
      elapsedNow < 5_000 ? 350 :
      elapsedNow < 15_000 ? 1_000 :
      POLL_INTERVAL_MS;
    // A push that landed during THIS poll's status read (the sleep's wake was not armed yet): read the status
    // again now instead of waiting out the interval. Bounded: it only fires for a push seen in this same poll,
    // and the next read moves pollCount on. A push the read RPC does not confirm yet falls back to the normal
    // cadence (no early 100 ms recheck; council r2 item 5).
    if (pushed && statusUnknown && pushSeenAtPoll === pollCount) {
      continue;
    }
    await new Promise<void>((r) => {
      const t = setTimeout(() => { wake = null; r(); }, interval);
      wake = () => { clearTimeout(t); wake = null; r(); };
    });
  }

  // Deadline passed. A push that landed during the last poll / sleep is not lost (council r1 LOW): one last
  // status read on this connection decides success or failure; a push alone decides nothing.
  // Always one last status read on this connection (not only after a push): an outcome that landed during the
  // last sleep is not turned into "timeout", and the read-RPC error check here is covered by a test.
  {
    try {
      // Bounded: this read must not push the timeout past its deadline by more than POST_DEADLINE_READ_MS
      // (fresh council 1; a 15 s read RPC made the timeout arrive 15 s late).
      let readTimer: ReturnType<typeof setTimeout> | undefined;
      const status = (
        await Promise.race([
          connection.getSignatureStatuses([signature], { searchTransactionHistory: true }),
          new Promise<never>((_, rej) => { readTimer = setTimeout(() => rej(new Error("post-deadline status read timed out")), POST_DEADLINE_READ_MS); }),
        ]).finally(() => clearTimeout(readTimer))
      ).value[0];
      if (status?.err) {
        const failed = new Error(`Transaction failed: ${safeStringify(status.err)}`);
        throw resentOrUnclear.has(signature) ? markRefusedAfterSigning(failed) : failed; // THE RULE (notTaken), as above
      }
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Transaction failed:")) throw e;
    }
  }
  throw new Error(
    `Confirmation timeout (${CONFIRMATION_POLL.maxMs / 1000}s) — tx may still land. Check explorer: ${signature}`
  );
  } finally {
    wake = null;
    if (subId !== null) {
      const id = subId;
      subId = null;
      void Promise.resolve()
        .then(() => connection.removeSignatureListener(id))
        .catch(() => {});
    }
  }
}

/**
 * Send a transaction with polling-based confirmation.
 *
 * Uses getSignatureStatuses polling instead of confirmTransaction,
 * which can falsely report "block height exceeded" when the tx
 * actually landed on-chain.
 */

/** Flat safety buffer stacked on top of exact fees/rent (BUG 17). */
const MIN_SOL_BALANCE_LAMPORTS = SOL_FLOOR_LAMPORTS;

/**
 * BUG 17: Sum the lamports moved by any SystemProgram CreateAccount instructions
 * in this transaction. The v17 first-deposit/InitPortfolio flow (useDeposit.ts,
 * useInitUser.ts, useCreateMarket.ts) prepends a CreateAccount instruction that
 * transfers rent-exempt lamports (currently ~0.066 SOL for the 9347-byte v17
 * portfolio) from the payer to the new account — lamports the fee-only
 * pre-flight balance check below never counted, so a low-SOL wallet passed
 * pre-flight and then failed on-chain with a raw System/SPL error.
 *
 * Detecting this by inspecting the instructions (rather than threading a new
 * "createsAccount" flag through every sendTx() call site) means a plain trade
 * — which never includes a CreateAccount instruction — is never over-charged.
 */
function getAccountCreationLamports(instructions: TransactionInstruction[]): number {
  let total = 0;
  for (const ix of instructions) {
    if (!ix.programId.equals(SystemProgram.programId)) continue;
    // System Program instruction layout (borsh): u32 discriminant | ...
    // CreateAccount (discriminant 0): u32 | u64 lamports | u64 space | Pubkey owner
    if (ix.data.length < 12) continue;
    if (ix.data.readUInt32LE(0) !== 0) continue; // only CreateAccount is used by these flows
    total += Number(readU64LE(ix.data, 4));
  }
  return total;
}

/**
 * GH#2623: thrown by `sendTx` (and the create-market batch pipeline in
 * useCreateMarket.ts) instead of prompting a fresh wallet signature once the
 * caller's `abortSignal` has fired. Distinct from a plain `Error` so a caller
 * can choose not to surface it as a failure (the operation was abandoned, not
 * rejected) — see `isTxCancelledError`.
 */
export class TxCancelledError extends Error {
  constructor(message = "Transaction cancelled — the page was left before this step started.") {
    super(message);
    this.name = "TxCancelledError";
  }
}

export function isTxCancelledError(err: unknown): boolean {
  return err instanceof TxCancelledError;
}

/** every failure of a send is recorded with its stage, program error and signature (lib/obs/report/press.ts), and thrown on unchanged */
export async function sendTx(params: SendTxParams): Promise<string> {
  try { return await sendTxRun(params); } catch (e) { noteTxFailure(e); throw e; }
}

async function sendTxRun({
  connection,
  wallet,
  instructions: instructionsIn,
  computeUnits = 200_000,
  signers = [],
  maxRetries = 2,
  onProgress,
  abortSignal,
  skipPreflight = false,
  simulateBeforeSign = false,
  selfHeal,
  onSelfHeal,
  vaultLpRepair,
  onVaultLpRepair,
  onSeniorDrawRepair,
  computeUnitsFromSim,
  onComputeUnits,
  preSignCheck,
  tested,
  quick,
}: SendTxParams): Promise<string> {
  if (!wallet.publicKey || (!wallet.signTransaction && !wallet.signAndSendTransaction)) {
    throw new Error("Wallet not connected");
  }
  // GH#2623: a caller (the create-market wizard, on unmount) may cancel a
  // multi-step chain BETWEEN steps. Without this, `create()`'s sequential
  // per-step flow kept calling sendTx for the NEXT step after the component
  // had already unmounted — a wallet popup for a market the user had already
  // navigated away from. Checked before any tx is built or signed; a step
  // already broadcast when the signal fires is left to confirm normally (see
  // the retry-loop check below — it stops FUTURE signatures, never an
  // already-submitted one; the confirmation poll ignores the signal).
  if (abortSignal?.aborted) {
    throw new TxCancelledError();
  }
  // v22dev item 15: no maintenance check here. sendTx cannot tell a close from an open, and the pause must never block
  // an exit; risk-increasing hooks check the pause themselves (lib/maintenance.ts) before they get here.

  // Check clock drift — genuinely non-blocking now (it was awaited serially
  // here despite its own "non-blocking" comment, costing two RPC round-trips
  // on the first submission of a session before the wallet popup could
  // appear). It self-caches for 5min; the warning below reads whatever the
  // last completed check found.
  // Devnet v2.2 (flag-gated, no-op and no RPC otherwise): append the bond-tranche / insurance-units account the wrapper
  // requires on tags 78 / 97 / 102 / 103 and 9 / 56 / 57 / 41 / 101 once the market has them (lib/v22/market-tails.ts).
  const instructions = isDevnetV22Enabled()
    ? await (await import("@/lib/v22/market-tails")).withMarketTailsV22(connection, new PublicKeyCtor(resolveDevnetProgramIds().wrapper), instructionsIn)
    : instructionsIn;
  // Loaded here, before the first attempt: a chunk that fails to load fails the send with nothing signed, never between two attempts.
  const selfHealLib = selfHeal ? await import("@/lib/self-heal") : null;
  const repairLibs =
    vaultLpRepair && !skipPreflight
      ? await Promise.all([import("@/lib/limits/vault-lp-repair"), import("@/lib/limits/senior-draw-repair")])
      : null;
  void checkClockDrift(connection).catch(() => {});
  const driftWarning = getClockDriftWarning();
  if (driftWarning) {
    // Log prominently — UI layer can also call getClockDriftWarning() to display a toast
    console.warn(`⚠️ ${driftWarning}`);
  }

  let lastError: Error | null = null;
  let lastSignature: string | undefined;
  // Signature of the tx signed by THIS attempt's legacy path, known before it is broadcast. Used ONLY
  // by the R2-S7 landed check; kept apart from `lastSignature` ("was sent atomically by the wallet"),
  // which gates the PERC-8388 no-rebuild SAFETY branch below.
  let preSendSignature: string | undefined;
  /** the transaction of this attempt. Every way out of here that says "it landed" goes through `landed`: the next press must then not sign the very same bytes again */
  let built: Transaction | undefined;
  const landed = (signature: string): string => { if (built) rememberLanded(built); return signature; };

  // P0b self-heal. Planned from the ORIGINAL instructions on EVERY attempt:
  // a repair that someone else (the keeper) landed meanwhile makes its engine
  // gate false, and resending that stale repair would revert the whole tx on
  // each retry (security review 2026-09-29, LOW). Attempt 0's plan starts
  // before the first blockhash fetch so the market read overlaps it.
  const feePayer = wallet.publicKey;
  const selfHealOn = !!selfHealLib && selfHealLib.isSelfHealEnabled() && !skipPreflight;
  const planHeal = (): Promise<SelfHealResult | null> =>
    selfHeal && selfHealLib && selfHealOn
      ? selfHealLib.planSelfHeal(
          {
            programId: selfHeal.programId,
            market: selfHeal.market,
            instructions,
            computeUnits,
            catchUp: selfHeal.catchUp ? { cranker: feePayer, portfolio: selfHeal.catchUp.portfolio, oracleTail: selfHeal.catchUp.oracleTail } : undefined,
          },
          selfHealLib.connectionSelfHealDeps(connection, selfHeal.market, feePayer),
        )
      : Promise.resolve(null);
  let selfHealPromise: Promise<SelfHealResult | null> = planHeal();
  let healedInstructions = instructions;
  let healedComputeUnits = computeUnits;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    // #3565 Low (sendTx internal re-sign): what this attempt did on the wire. "none" = nothing was handed to a wallet or an RPC
    // for broadcast; "rejected-preflight" = our own sendRawTransaction was refused by the RPC's preflight (never forwarded);
    // "attempted" = it may be on the wire. Only the first two make an expiry error safe to re-sign after without waiting.
    let broadcast = "none" as "none" | "rejected-preflight" | "attempted";
    let sentBlockhash: string | undefined;
    try {
      // Latency: kick the blockhash fetch off FIRST so it overlaps the fee
      // lookup below (both usually resolve instantly from their caches after
      // a prewarmTxLanding call; retries force a fresh blockhash since a
      // stale one is a plausible cause of the failure being retried).
      const blockhashPromise = getFreshBlockhash(connection, attempt > 0, `sendTx attempt ${attempt + 1}${signers.length ? ` (+${signers.length} keypair signer)` : ""}`);
      blockhashPromise.catch(() => {}); // awaited below; where the press ends before that, its failure is nobody's
      if (selfHealOn) {
        if (attempt > 0) selfHealPromise = planHeal();
        const heal = await selfHealPromise;
        healedInstructions = instructions;
        healedComputeUnits = computeUnits;
        if (heal) {
          // The heal simulation omits the CU-price ix this tx adds below, so a repaired list can pass
          // it and still exceed the packet once signed (a large first trade + many catch-up cranks).
          // Keep it only if the final tx fits; otherwise send unchanged, as when it doesn't simulate.
          const fits = heal.outcome !== "repaired" || finalTxWireSize(heal.instructions, feePayer) <= PACKET_DATA_SIZE;
          if (!fits) console.warn("[self-heal] repairs do not fit one transaction; the keeper must catch up");
          onSelfHeal?.(fits ? heal : { ...heal, instructions, computeUnits, repairs: [], catchUpCranks: 0, outcome: "oversize" });
          if (fits && heal.outcome === "repaired") {
            healedInstructions = heal.instructions;
            healedComputeUnits = heal.computeUnits;
            console.info(`[self-heal] prepended ${heal.repairs.map(selfHealLib!.describeRepair).join(", ")}`);
          }
        }
      }
      if (vaultLpRepair && !skipPreflight && repairLibs && repairLibs[0].isVaultLpSelfHealEnabled()) {
        const [{ planVaultLpRepair, connectionVaultLpRepairDeps }, { planSeniorDrawRepair, connectionSeniorDrawRepairDeps }] = repairLibs;
        // Planned from the (P0b-healed) list on EVERY attempt, like P0b: a crank someone
        // else landed meanwhile makes the valuation current and the repair is dropped.
        if (!selfHealOn) {
          healedInstructions = instructions;
          healedComputeUnits = computeUnits;
        }
        const r = await planVaultLpRepair(
          {
            programId: vaultLpRepair.programId,
            market: vaultLpRepair.market,
            cranker: feePayer,
            instructions: healedInstructions,
            computeUnits: healedComputeUnits,
            oracleTail: vaultLpRepair.oracleTail,
          },
          connectionVaultLpRepairDeps(connection, vaultLpRepair.market, feePayer),
        );
        onVaultLpRepair?.(r);
        if (r.outcome === "repaired") {
          healedInstructions = r.instructions;
          healedComputeUnits = r.computeUnits;
          console.info("[vault-lp-repair] prepended the vault-LP refresh crank");
        }
        // d119eebd senior draw: 87 -> crank the vault LP; 88 -> recall (98) before the 77.
        const d = await planSeniorDrawRepair(
          {
            programId: vaultLpRepair.programId,
            market: vaultLpRepair.market,
            cranker: feePayer,
            instructions: healedInstructions,
            computeUnits: healedComputeUnits,
            oracleTail: vaultLpRepair.oracleTail,
          },
          connectionSeniorDrawRepairDeps(connection, feePayer),
        );
        onSeniorDrawRepair?.(d);
        if (d.outcome === "cranked" || d.outcome === "recalled" || d.outcome === "other-pot") {
          healedInstructions = d.instructions;
          healedComputeUnits = d.computeUnits;
          console.info(`[senior-draw-repair] ${d.outcome}${d.recallAtoms !== undefined ? ` ${d.recallAtoms}` : ""}`);
        }
      }

      // SH-1: the CU-sizing simulation IS the pre-sign verdict when it runs — a refusal
      // here never opens the wallet, and a green one is not simulated a second time.
      // The fee is asked for beside the simulation, not after it: neither needs the other, and the wallet opens a read earlier. It never rejects (getPriorityFee falls back)
      const feeAhead = attempt === 0 && computeUnitsFromSim ? getPriorityFee(connection) : null;
      // The balance likewise: what it is compared with needs the simulation's units, reading it does not. Its failure is looked at where it is used
      // A test run from a moment before the press, of this very list, is the verdict that stands here; its balance was asked with it
      const ahead = attempt === 0 && tested && tested.of === instructionsIn && healedInstructions === instructionsIn && isFreshAge(tested.at, TESTED_MS) ? tested : undefined;
      let balanceAhead = attempt === 0 && computeUnitsFromSim ? (ahead ? () => Promise.resolve(ahead.balance) : askPayerBalance(connection, feePayer)) : undefined;
      let testedAt = 0;
      let gateGreen = false;
      if (computeUnitsFromSim) {
        let g = ahead ? ahead.gate : await simulateForGate(connection, feePayer, healedInstructions);
        if (g.err && !skipPreflight) {
          // A wallet short of the rent for an account this tx creates (a first trade's portfolio)
          // fails here, before the balance check below runs. Name the shortfall ("add at least X
          // SOL") instead of the generic refusal; checkSufficientBalance only throws when short.
          const rentLamports = getAccountCreationLamports(instructions);
          if (rentLamports > 0) {
            const fees = estimateFees(signedComputeUnitLimit(g.consumed, computeUnitsFromSim), PRIORITY_FEE_FALLBACK, 1 + signers.length);
            const noSol = SHORT_OF_SOL.test(`${safeStringify(g.err)} ${g.logs.join(" ")}`);
            const seen = await checkSufficientBalance(connection, wallet.publicKey, fees, rentLamports, balanceAhead && { asked: balanceAhead, since: g.slot ?? 0, retryUnread: noSol });
            if (seen !== undefined) {
              balanceAhead = () => Promise.resolve(seen);
              // Enough SOL, and the test run was refused for the lack of it: it arrived while that run was out. One more run; where the node gives that one no answer
              // (an error, or none within ANSWER_MS), the first stands
              if (noSol) {
                const again = await within(simulateForGate(connection, feePayer, healedInstructions), ANSWER_MS).catch(() => null);
                if (again && !again.rpcFailed) g = again;
              }
            }
          }
          if (g.err) throw new SimulationRefusal(g.err, g.logs, g.simulated);
        }
        testedAt = g.slot ?? 0;
        gateGreen = !g.err && !g.rpcFailed;
        healedComputeUnits = signedComputeUnitLimit(g.consumed, computeUnitsFromSim);
        onComputeUnits?.({ limit: healedComputeUnits, consumed: g.consumed });
      }

      // Get dynamic priority fee on first attempt (cached 45s)
      const priorityFee = attempt === 0 ? await (feeAhead ?? getPriorityFee(connection)) : priorityFeeFallback();

      // Pre-flight fee estimation and balance check (first attempt only).
      // Started here, awaited just before signing — it runs CONCURRENTLY with
      // the blockhash fetch + tx build instead of adding its own serial RPC
      // round-trip to the popup latency.
      let balanceCheckPromise: Promise<void> | null = null;
      if (attempt === 0) {
        const numSignatures = 1 + signers.length; // wallet + additional signers
        const fees = estimateFees(healedComputeUnits, priorityFee, numSignatures);
        // BUG 17: only non-zero when this tx actually creates an account (e.g.
        // init/first-deposit's InitPortfolio) — a plain trade's instructions
        // contain no CreateAccount ix, so this is 0 and behavior is unchanged.
        const accountCreationLamports = getAccountCreationLamports(instructions);
        balanceCheckPromise = checkSufficientBalance(connection, wallet.publicKey, fees, accountCreationLamports, balanceAhead && { asked: balanceAhead, since: testedAt }).then(() => {});
        balanceCheckPromise.catch(() => {}); // its "add X SOL" is thrown where it is awaited, before the wallet opens
      }

      // PERC-8388: Strip any Lighthouse assertion instructions that may have been
      // injected into the instruction array by wallet middleware or upstream hooks.
      // This is a defensive filter — our code doesn't add these, but wallet extensions
      // or provider wrappers might contaminate the instruction list before it reaches sendTx.
      const cleanInstructions = healedInstructions.filter(
        (ix) => ix.programId.toBase58() !== LIGHTHOUSE_PROGRAM_ID
      );

      const tx = (built = new Transaction());
      // v17 wrapper installs a custom 128KB heap allocator and aborts ("Access
      // violation in heap section") on its first heap allocation unless the tx
      // requests the full heap frame. Must be the FIRST instruction. (issue #176)
      tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }));
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: healedComputeUnits }));
      tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFee }));
      for (const ix of cleanInstructions) {
        tx.add(ix);
      }

      tx.recentBlockhash = await blockhashPromise;
      tx.feePayer = wallet.publicKey;
      await freshenIfDuplicateOfLanded(connection, tx);

      // Balance sufficiency must still resolve BEFORE the user is asked to
      // sign (its "add X SOL" error beats a cryptic on-chain failure) — but
      // it ran concurrently with everything above instead of serially.
      if (balanceCheckPromise) await balanceCheckPromise;

      // Simulation: catch program errors before anything is broadcast.
      // Skipped when skipPreflight is true (PERC-8388: wallet middleware injects
      // assertion IXs that fail simulation but aren't in our actual tx).
      // Skipped when extra signers are present — the wallet hasn't signed yet
      // so simulation would fail with MissingRequiredSignature.
      //
      // WHERE it runs depends on the signing path:
      // - signAndSendTransaction (atomic sign+broadcast): the wallet puts the
      //   tx on the wire the moment the user approves, so simulation must
      //   complete BEFORE the popup — unchanged behavior.
      // - signTransaction (we broadcast ourselves): the simulation and the
      //   wallet-approval popup run CONCURRENTLY, and the broadcast below is
      //   gated on the simulation verdict. Identical safety property —
      //   nothing that fails simulation is ever broadcast — but the popup
      //   appears one full RPC round-trip sooner, and the user's reading/
      //   approval time absorbs the simulation latency entirely.
      //
      // The atomic path is MAINNET-ONLY. With signAndSendTransaction the wallet
      // picks the cluster it SUBMITS to, and Solflare resolves that to mainnet
      // even when we pass chain "solana:devnet" — its popup blocks with "Network
      // mismatch … this transaction is for mainnet", and only on the steps that
      // reach this branch (single-signer: Initialize LP, Deposit & finalize),
      // never on the multi-signer steps that sign-then-we-submit below. On devnet
      // we therefore always sign, then submit through our own RPC — the path every
      // multi-signer step already takes on devnet. PERC-8388's reason for the
      // atomic path (no post-sign window for Lighthouse/Blowfish to inject
      // assertion instructions) is a mainnet wallet-guard concern.
      const usesAtomicSend =
        !!wallet.signAndSendTransaction && signers.length === 0 && getNetwork() !== "devnet";
      const runSimulation = (): Promise<void> => presimulateOrThrow(connection, tx);
      // UX WP-1 (SH-1): simulate BEFORE the wallet opens, on every network and also with
      // keypair signers (sigVerify:false, so missing signatures don't matter). A refusal
      // throws SimulationRefusal and the wallet is never prompted. The only skips: the
      // Lighthouse fallback (skipPreflight) and a green CU-sizing simulation of this exact
      // list above. `simulateBeforeSign` is kept for callers; it is now the default.
      void simulateBeforeSign;
      const wantSimulation = !skipPreflight && !gateGreen;
      if (wantSimulation) {
        await runSimulation();
      }
      // GH#2623: re-checked after this attempt's last await (planning, CU gate, simulation): the
      // signal can fire while those ran, and a green simulation must not then open the wallet.
      // Nothing has been signed yet.
      if (abortSignal?.aborted) {
        throw new TxCancelledError();
      }
      // Last gate before the wallet: a caller's check (the busy-side fee has not risen since the confirm screen). Nothing is signed if it throws.
      if (preSignCheck) await preSignCheck();
      // ================================================================
      // PERC-8388: Use signAndSendTransaction when available.
      // This is the definitive fix for Lighthouse/Blowfish injection.
      // The wallet signs and broadcasts atomically — there is no post-sign
      // window for middleware to inject assertion instructions.
      // ================================================================
      if (usesAtomicSend && wallet.signAndSendTransaction) {
        // Only use atomic sign+send when there are no extra signers.
        // signAndSendTransaction may drop partial signatures from keypair signers.
        try {
          broadcast = "attempted"; // the wallet broadcasts on approval: a failure from here on is not proof nothing was sent
          sentBlockhash = tx.recentBlockhash ?? undefined;
          const sigBytes = await wallet.signAndSendTransaction(tx);
          // Privy returns raw signature bytes (64 bytes). Convert to base58.
          lastSignature = bs58.encode(sigBytes);
        } catch (sendErr) {
          const sendMsg = extractTxErrorMessage(sendErr);
          // Lighthouse-specific failure → user-friendly message. Gated on an
          // actual failure signal, not mere program-id presence: nested logs
          // can contain PASSING Lighthouse assertion lines while the real
          // failure lives elsewhere.
          if (isLighthouseFailureMessage(sendMsg)) {
            throw new Error(
              "Transaction blocked by wallet security (Blowfish/Lighthouse). " +
              "Your wallet's transaction guard flagged this as unknown. " +
              "Try disabling transaction simulation in your wallet settings, " +
              "or use a different wallet. This is a known issue for new DeFi programs.",
              { cause: sendErr }
            );
          }
          // The wallet signs AND broadcasts, and gives no signature on error (Privy's error carries none), so this cannot
          // be confirmed by signature. An error that does not prove the tx never left (a timeout, a network drop, an
          // opaque "Unexpected error", a blockhash expiry) must not read "nothing was sent": a retry would send it
          // twice. Surface the "may still land" class every caller already guards its retry with.
          if (!isNotBroadcast(sendErr) && atomicSendMayHaveBroadcast(sendErr, sendMsg)) {
            throw new Error(
              "Confirmation timeout: your wallet did not say whether this transaction was sent, so it may still land. Check your wallet activity or balance before trying again.",
              { cause: sendErr },
            );
          }
          // Throw the EXTRACTED message: wallets (notably Privy) wrap program
          // failures in a generic "Unexpected error" whose real detail lives
          // in nested cause/logs — rethrowing sendErr verbatim discarded it.
          // The original error rides along as `cause` for debugging.
          const err = new Error(sendMsg, { cause: sendErr });
          throw isRateLimitText(sendMsg) ? markRefusedAfterSigning(err) : err; // the user approved it: only they open the wallet again
        }
      } else if (wallet.signTransaction) {
        // Fallback: signTransaction + sendRawTransaction (legacy path)
        await refreshBlockhashBeforeHandoff(connection, tx).catch(() => false);
        const signed = await wallet.signTransaction(tx);

        // Add keypair signatures AFTER wallet signs — Privy embedded wallets
        // may strip unknown signatures during their signing flow.
        if (signers.length > 0) {
          for (const signer of signers) {
            signed.partialSign(signer);
          }
        }

        // PERC-8388: Detect Lighthouse injection and warn
        const lighthouseIxs = signed.instructions.filter(
          (ix) => ix.programId.toBase58() === LIGHTHOUSE_PROGRAM_ID
        );
        if (lighthouseIxs.length > 0) {
          console.warn(
            `[sendTx] PERC-8388: Wallet injected ${lighthouseIxs.length} Lighthouse IX(s). ` +
            `Sending with skipPreflight=true as workaround.`
          );
          skipPreflight = true;
        }

        // Capture the signature BEFORE broadcasting. A tx's signature is its
        // fee payer's (first) signature and is fixed once signed, so we know it
        // before sendRawTransaction. If the send then THROWS (timeout, dropped
        // connection, blockhash lag on a load-balanced RPC) the tx may still
        // have landed; without this, `lastSignature` stayed unset on a throw and
        // the R2-S7 landed check in the catch below was silently skipped.
        if (signed.signature) {
          preSendSignature = bs58.encode(signed.signature);
        }
        // Serialized before "attempted": a size or missing-signature error never left the browser.
        const wire = signed.serialize();
        try {
          broadcast = "attempted";
          sentBlockhash = signed.recentBlockhash ?? undefined;
          lastSignature = await sendSignedBytes(connection, wire, { skipPreflight: skipPreflight ?? false, once: maxRetries === 0, abortSignal });
        } catch (sendErr) {
          // The RPC's preflight refused an expired / unknown blockhash: it never forwards such a tx, so a re-sign is safe.
          if (!skipPreflight && isBlockhashExpiredError(sendErr)) broadcast = "rejected-preflight";
          // The bytes may be on the wire (the proxy forwarded them and then failed, a dropped fetch, a 5xx): confirm the
          // tx like any sent one. The poll below returns it landed, reports its on-chain failure, or times out "may still
          // land" with its signature. Never "nothing was sent", never a re-sign (#3570).
          if (preSendSignature && broadcast === "attempted" && sendMayHaveBroadcast(sendErr)) {
            lastSignature = preSendSignature;
          } else {
            const sendMsg = extractTxErrorMessage(sendErr);
            const isBatchError =
              sendMsg.includes("Missing response from batch") ||
              sendMsg.includes("failed to get recent blockhash") ||
              sendMsg.includes("RPC response error");

            if (isBatchError) {
              console.warn(
                `[sendTx] Batch RPC error (attempt ${attempt + 1}); will retry.`
              );
              throw sendErr;
            }
            // One source of log lines: the filtered extract (+ getLogs() lines
            // it couldn't see), deduped — see buildSendErrorMessage. Original
            // error preserved as `cause`.
            throw new Error(buildSendErrorMessage(sendErr), { cause: sendErr });
          }
        }
      } else {
        throw new Error("Wallet not connected — no sign method available");
      }

      // Poll for confirmation instead of using confirmTransaction
      // (confirmTransaction falsely reports "block height exceeded" on devnet)
      // No abortSignal here: the tx is already broadcast, so aborting the poll cannot stop it. It
      // only turned a trade that still fills into an error the ticket read as "nothing was sent".
      await pollConfirmation(connection, lastSignature, onProgress, undefined, quick);
      rememberLanded(tx);

      return lastSignature;
    } catch (e) {
      const msg = errorText(e);
      lastError = e instanceof Error ? e : new Error(msg);

      // Use the shared predicate so every blockhash-miss spelling is retried —
      // notably the RPC's own "BlockhashNotFound" (no spaces), which the old
      // inline `includes("Blockhash not found")` check missed, so a preflight/
      // send blockhash lag on the load-balanced RPC was thrown straight to the
      // user instead of retried with a fresh blockhash.
      const isBlockhashExpired = isBlockhashExpiredError(lastError);

      // If clock drift is large, enrich the error message for the user
      if (isBlockhashExpired && cachedClockDriftSeconds > MAX_CLOCK_DRIFT_SECONDS) {
        lastError = new Error(
          `${msg} — Your system clock is ${cachedClockDriftSeconds}s out of sync. ` +
          `Please sync your system clock (Settings → Date & Time → Set Automatically) and retry.`
        );
      }

      if (isBlockhashExpired) {
        // The node's preflight refused the send (it never forwards such a tx) and no attempt is left to re-sign: the outcome is known, so answer
        // at once. The status read below guards a RE-SIGN; with none left it could only delay the answer (council lpe1222-r5 G2b).
        if (broadcast === "rejected-preflight" && attempt >= maxRetries) throw lastError;
        // R2-S7: Before retrying, check if the original tx actually landed
        const landedCheckSig = preSendSignature ?? lastSignature;
        if (landedCheckSig) {
          try {
            const statusResp = await connection.getSignatureStatuses([landedCheckSig], {
              searchTransactionHistory: true,
            });
            const prevStatus = statusResp.value[0];
            if (
              prevStatus &&
              !prevStatus.err &&
              (prevStatus.confirmationStatus === "confirmed" ||
                prevStatus.confirmationStatus === "finalized")
            ) {
              return landed(landedCheckSig); // Already landed — no retry needed
            }
          } catch {
            // RPC error checking status: decided below (a definite pre-broadcast rejection may still be retried)
          }
        }

        // #3565 Low: never re-sign after an AMBIGUOUS outcome. If the tx may be on the wire, wait until it either lands
        // (return it), fails on chain, or provably cannot land any more (its blockhash expired with no status). Anything
        // else is confirmed like a sent tx (below).
        if (broadcast === "attempted") {
          const sig = preSendSignature ?? lastSignature;
          const outcome = sig && sentBlockhash ? await awaitAmbiguousOutcome(connection, sig, sentBlockhash) : "unknown";
          if (outcome === "landed" && sig) return landed(sig);
          // Not proven gone: confirm it like any sent tx. Thrown straight away, the blockhash text read "nothing was
          // sent" and was retried as transient, and a fast "unknown" (one failed status read) reached the 30 s
          // watchers while the tx could still land. pollConfirmation lands it, reports its on-chain failure, or
          // times out "may still land" with its signature.
          if (outcome !== "not-landed" && sig) {
            await pollConfirmation(connection, sig, onProgress);
            return landed(sig);
          }
          throw markRefusedAfterSigning(lastError); // it was unclear, so a new signature is the user's decision (notTaken), also when it is gone
        }

        // The landed / ambiguous-outcome checks above also run on the last attempt; only a re-sign needs one left.
        if (attempt >= maxRetries) throw lastError;

        // SAFETY: If the wallet used signAndSendTransaction (atomic sign+broadcast),
        // do NOT rebuild and re-send — the first tx may still land on-chain, and
        // re-sending would execute the operation twice (double trade, double fee).
        // Instead, only extend polling for the existing signature.
        if (wallet.signAndSendTransaction && lastSignature) {
          // Give the original tx more time to land before giving up
          await new Promise((r) => setTimeout(r, 4000));
          try {
            const retryStatus = await connection.getSignatureStatuses([lastSignature], {
              searchTransactionHistory: true,
            });
            const s = retryStatus.value[0];
            if (s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
              return landed(lastSignature);
            }
          } catch { /* fall through to throw */ }
          throw lastError;
        }

        // GH#2623: re-checked here (not just at entry) because the signal can
        // fire WHILE this attempt was in flight — e.g. the component unmounted
        // during the R2-S7 status check above. Without this, a blockhash-expiry
        // retry would rebuild and re-sign (a fresh wallet popup) for a step the
        // caller has already abandoned.
        if (abortSignal?.aborted) {
          throw new TxCancelledError();
        }

        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }

      throw lastError;
    }
  }

  throw lastError ?? new Error("Transaction failed after retries");
}

/**
 * False only when the send error PROVES the tx never left: a refusal the RPC node returns itself, before it forwards
 * (preflight, signature, size, version, node health, malformed request), the node's own expiry refusal, or a 4xx (the
 * proxy refusing before it forwards; 429 = every upstream refused for rate). Anything else may have been broadcast:
 * the proxy's "Upstream RPC request failed" after forwarding, a 5xx / 408, a dropped fetch, a timeout, an unknown shape.
 * "Already been processed" means it was. web3.js drops the JSON-RPC code, so the node's text is matched.
 */
const NODE_REFUSAL =
  /^(transaction simulation failed|transaction signature verification failure|transaction precompile verification failure|transaction signature length mismatch|transaction version|invalid transaction|base64 encoded .* too large|failed to deserialize|invalid base64|invalid params|invalid request|method not found|parse error|minimum context slot has not been reached|node is (behind|unhealthy))/i;
export function sendMayHaveBroadcast(err: unknown): boolean {
  const msg = (err instanceof SendTransactionError ? String(err.transactionError?.message ?? "") : errorText(err)).trim();
  if (/already been processed/i.test(msg)) return true;
  if (isBlockhashExpiredError(err)) return false; // sendTx's #3570 branch owns the skipPreflight case
  if (err instanceof SendTransactionError) return !NODE_REFUSAL.test(msg);
  return !/^4(?!08)\d\d\b/.test(msg); // web3.js's non-2xx text is "<status> <statusText>: <body>"
}

/** signatures of transactions that were sent again, or whose sending ended unclear: see THE RULE at notTaken */
const resentOrUnclear = new Set<string>();

/** Waits before the same signed bytes are sent again after a rate limit: 12 s in all, longer than the proxy's own 10 s window and well inside the blockhash's life. */
const RATE_LIMIT_RESEND_MS = [1_000, 2_000, 4_000, 5_000];
/** no re-send starts later than this after the first send, however slowly the refusals come */
const RATE_LIMIT_RESEND_WITHIN_MS = 15_000;
/**
 * THE RULE (council send-429 r1-r3): once signed bytes went out again, or it is unclear what became of them, the app never opens the wallet again
 * by itself. The user presses again. It is kept here, at the exit of every send, and not in the retry loops: each loop repeats only errors it
 * recognises by code or text (stale price, expired blockhash, ...), so after a re-send every refusal leaves as this ONE error, whose text and causes
 * carry none of those. Unclear outcomes leave as "may still land" (pollConfirmation), which no loop repeats either. One that was taken after all and
 * then FAILED on chain keeps its reason for the user and carries the mark every loop looks for first (isRefusedAfterSigning).
 * __tests__/lib/wallet-rule.test.ts runs every sender against every answer and fails when a new one appears that is not in its table.
 */
export function notTaken(refusal: unknown): Error {
  const err = markRefusedAfterSigning(new Error("429 Too Many Requests: the network did not take this transaction"));
  Object.defineProperty(err, "refusal", { value: refusal, enumerable: false }); // for logs only; not `cause`, which the loops' code readers walk
  return err;
}

/**
 * Sends signed bytes; an HTTP 429 (refused before it was forwarded, see sendMayHaveBroadcast) sends the SAME bytes again, so
 * a busy RPC does not cost the user a second signature. One signature lands at most once.
 * One send only for a flow that promises that (`once`: sendTx with maxRetries 0, as the liquidity withdrawal and the market
 * creation of a sequential launch do), and without preflight (wallets that add Lighthouse checks): there an expired
 * transaction would be taken in and read as "may still land". Stop pressed during a wait ends it: nothing was sent.
 * Throws the first answer as it is; after a rate limit only `notTaken`, or the error of a send that may have gone out (the caller confirms it).
 */
export async function sendSignedBytes(
  connection: Connection, wire: Uint8Array,
  o: { skipPreflight: boolean; once?: boolean; abortSignal?: AbortSignal },
): Promise<string> {
  const start = monotonicNow();
  for (let i = 0; ; i++) {
    try {
      const sent = await connection.sendRawTransaction(wire, { skipPreflight: o.skipPreflight, maxRetries: 5 });
      if (i > 0) resentOrUnclear.add(sent);
      return sent;
    } catch (e) {
      const limited = !(e instanceof SendTransactionError) && /^429\b/.test(errorText(e).trim());
      if (!limited) {
        const signature = bs58.encode(wire.subarray(1, 65)); // the fee payer's, first in the wire
        if (i > 0 || sendMayHaveBroadcast(e)) resentOrUnclear.add(signature);
        if (i === 0 || sendMayHaveBroadcast(e)) throw e;
        // Refused after a re-send. "Blockhash not found" is no proof that it expired: a node that lags does not know a new blockhash either.
        const seen = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true }).then((r) => r.value[0], () => null);
        if (seen) return signature; // a node has it after all: the caller confirms it, or reports its failure on chain
        throw notTaken(e);
      }
      const wait = o.once || o.skipPreflight || o.abortSignal?.aborted ? undefined : RATE_LIMIT_RESEND_MS[i];
      if (wait === undefined || monotonicNow() - start + wait > RATE_LIMIT_RESEND_WITHIN_MS) throw notTaken(e);
      await new Promise<void>((r) => {
        const t = setTimeout(r, wait);
        o.abortSignal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
      });
      if (o.abortSignal?.aborted) throw notTaken(e);
    }
  }
}

const NOT_BROADCAST = Symbol.for("percolator.notBroadcast");
/**
 * Marks a wallet-bridge failure as provably BEFORE the broadcast (signing stage, serialize, a definite refusal), so
 * sendTx reports the original message ("nothing was sent") instead of running the ambiguity classifier on it.
 * Returns the same Error object (a non-Error is wrapped), so the message and type are unchanged.
 */
export function markNotBroadcast(e: unknown): Error {
  const err = e instanceof Error ? e : new Error(typeof e === "string" ? e : errorText(e));
  Object.defineProperty(err, NOT_BROADCAST, { value: true, enumerable: false });
  return err;
}
export function isNotBroadcast(e: unknown): boolean {
  for (let cur: unknown = e, depth = 0; cur instanceof Error && depth < 4; cur = (cur as { cause?: unknown }).cause, depth++) {
    if ((cur as unknown as Record<symbol, unknown>)[NOT_BROADCAST] === true) return true;
  }
  return false;
}

/**
 * The wallet-atomic send (signAndSendTransaction) failed: false only when the error proves nothing was broadcast.
 * That is a user decline, the wallet's own pre-broadcast simulation / program refusal, a node refusal text, or a 4xx.
 * Anything else, including a blockhash expiry (the wallet may have sent it first), counts as maybe sent.
 */
const ATOMIC_REFUSAL =
  /transaction simulation failed|custom program error|instructionerror|insufficient (funds|lamports)|attempt to debit|signature verification|invalid (params|transaction|request)|too large|failed to deserialize|account not found|user (rejected|declined|denied|cancell?ed|canceled) (the )?(request|transaction|signature|approval)|rejected by the user|user closed (the )?(wallet|popup|pop-up|window|modal)|user_exited|not approved by (the )?user/i;
export function atomicSendMayHaveBroadcast(err: unknown, extractedMsg: string = errorText(err)): boolean {
  const msg = `${extractedMsg} ${errorText(err)}`;
  if (/already been processed|upstream rpc request failed/i.test(msg)) return true; // the proxy's -32603 may have forwarded it, even inside "Simulation failed. Message: ..."
  if (ATOMIC_REFUSAL.test(msg)) return false;
  // A decline by CODE or NAME (EIP-1193 4001, Privy exited_*), which can carry no wording. Never by loose words: "aborted",
  // "cancelled" and "rejected" also read in a fetch abort, a socket hang-up or an RPC timeout, where the tx may have gone.
  if (isUserDeclineByCode(err)) return false;
  // Privy 3.41 rejects a closed modal with Error("User exited the modal before submitting the transaction") as the CAUSE of a
  // PrivyClientError("Failed to connect to wallet", ..., "transaction_failure"); it only throws that before submit. Solflare's
  // "Transaction cancelled" is a decline or an expired popup, which cannot land. Both are matched exactly, along the cause chain.
  for (let cur: unknown = err, depth = 0; cur && typeof cur === "object" && depth < 5; cur = (cur as { cause?: unknown; error?: unknown }).cause ?? (cur as { error?: unknown }).error, depth++) {
    const m = String((cur as { message?: unknown }).message ?? "").trim();
    if (/^user exited the modal before submitting the transaction\.?$/i.test(m) || /^transaction cancell?ed\.?$/i.test(m)) return false;
  }
  if (/^\s*4(?!08)\d\d\b/.test(extractedMsg)) return false;
  return true;
}

/** Test seam for {@link awaitAmbiguousOutcome}'s cadence. */
export const AMBIGUOUS_OUTCOME_WAIT = { intervalMs: 2_000, maxMs: 100_000 };

/**
 * #3565 Low: the outcome of a tx that may be on the wire, without re-sending anything.
 *  - "landed": confirmed / finalized without error;
 *  - "failed": it landed and failed on chain (a re-sign would not be a retry of a lost tx);
 *  - "not-landed": no status, and its blockhash is no longer valid (re-checked once after), so it can never land;
 *  - "unknown": an RPC error, a missing capability, or still pending when the wait ends.
 * Only "not-landed" makes a re-sign safe.
 */
export async function awaitAmbiguousOutcome(
  connection: Connection,
  signature: string,
  blockhash: string,
): Promise<"landed" | "failed" | "not-landed" | "unknown"> {
  const status = async () => (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0] ?? null;
  const start = monotonicNow();
  try {
    while (monotonicNow() - start <= AMBIGUOUS_OUTCOME_WAIT.maxMs) {
      const st = await status();
      if (st?.err) return "failed";
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return "landed";
      if (!st) {
        if (typeof connection.isBlockhashValid !== "function") return "unknown";
        const valid = (await connection.isBlockhashValid(blockhash, { commitment: "processed" })).value;
        if (!valid) {
          const again = await status();
          if (!again) return "not-landed";
          if (again.err) return "failed";
          if (again.confirmationStatus === "confirmed" || again.confirmationStatus === "finalized") return "landed";
        }
      }
      await new Promise((r) => setTimeout(r, AMBIGUOUS_OUTCOME_WAIT.intervalMs));
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}

/**
 * True if `err` indicates the transaction's blockhash/blockheight expired
 * (it never landed within its ~150-slot, ~60-90s validity window) rather
 * than some other send/simulation failure. Used by the market-launch batch
 * pipeline (`hooks/useCreateMarket.ts`'s `attemptFreshBatchedLaunch`) to
 * decide whether a broadcast failure is worth recovering from — refreshing
 * the blockhash and re-signing just the not-yet-landed remainder of the
 * batch — versus a generic error that should simply propagate.
 *
 * Matches:
 *  - web3.js's `TransactionExpiredBlockheightExceededError` class.
 *  - The message variants this file's own retry logic already recognizes
 *    above (`isBlockhashExpired` in `sendTx`): "Blockhash not found", "block
 *    height exceeded".
 *  - The raw JSON-RPC "BlockhashNotFound" transaction-error string some
 *    `sendRawTransaction` failures surface verbatim.
 *
 * Deliberately does NOT match generic send failures (program errors,
 * insufficient funds, network hiccups, "Missing response from batch", etc.)
 * — only genuine expiry should trigger an extra re-approval popup.
 */
export function isBlockhashExpiredError(err: unknown): boolean {
  if (err instanceof TransactionExpiredBlockheightExceededError) return true;
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (!msg) return false;
  const lower = msg.toLowerCase();
  return (
    lower.includes("blockhash not found") ||
    lower.includes("block height exceeded") ||
    lower.includes("blockhashnotfound") ||
    // Consistency with `sendTx`'s own retry predicate above, which also treats
    // "has expired" as an expiry signal.
    lower.includes("has expired")
  );
}

/**
 * True if `err` is `pollConfirmation`'s "Confirmation timeout" — the tx WAS
 * submitted (it has a signature) but didn't confirm within CONFIRMATION_POLL.maxMs
 * (~= the blockhash validity window). Distinct from `isBlockhashExpiredError`:
 * an expiry error means the send was REJECTED (never accepted, no signature),
 * whereas a timeout means the tx may have landed and MUST be status-checked
 * (via `checkSignatureLanded`) before any rebuild — re-broadcasting a rebuilt
 * tx whose original actually landed would re-run a createAccount that already
 * succeeded and hard-fail the operation.
 */
export function isConfirmationTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return msg.toLowerCase().includes("confirmation timeout");
}

/**
 * GH#2804: the signature of a submitted tx whose confirmation timed out, or null. `broadcastSignedTx`
 * attaches it as `err.signature`; `sendTx` does not, but `pollConfirmation`'s message ends with
 * "Check explorer: <sig>". Null for any other error (nothing was submitted, or no signature known).
 */
export function timedOutSignature(err: unknown): string | null {
  if (!isConfirmationTimeoutError(err)) return null;
  const attached = (err as { signature?: unknown } | null)?.signature;
  if (typeof attached === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(attached)) return attached;
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const m = /check explorer:\s*([1-9A-HJ-NP-Za-km-z]{64,88})\b/i.exec(msg);
  return m ? m[1] : null;
}

/**
 * Definitive on-chain status of a submitted signature, for the "did it land
 * before I rebuild?" check (mirrors `sendTx`'s R2-S7 landing check). Uses
 * `searchTransactionHistory: true` so a confirmed-but-status-aged tx isn't
 * mis-reported as missing.
 *  - "landed"    → confirmed/finalized with no error: treat as success, do NOT rebuild.
 *  - "not-found" → genuinely absent (dropped): safe to rebuild against a fresh blockhash.
 *  - "unknown"   → on-chain error, or an RPC failure that leaves it indeterminate:
 *                  caller must NOT rebuild (could double-execute) and should propagate.
 *
 * GH#2623: a "not-found" verdict authorizes the caller to rebuild + re-sign
 * (a fresh wallet popup), so a false negative here is not free — it re-prompts
 * the user for a step that already landed. On the load-balanced devnet RPC
 * (the same "BlockhashNotFound" propagation-lag gremlin as eb10959 / #2603 /
 * #2598 / #2400), a single query can land on a backend node that has not yet
 * indexed a signature confirmed moments earlier by a DIFFERENT node. One
 * short-delay retry before concluding "not-found" — cheap (one extra read)
 * and only taken on the rare path where the first query already missed.
 */
export async function checkSignatureLanded(
  connection: Connection,
  signature: string,
): Promise<"landed" | "not-found" | "unknown"> {
  const queryOnce = async (): Promise<"landed" | "not-found" | "unknown"> => {
    try {
      const resp = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      const st = resp.value[0];
      if (st?.err) return "unknown"; // failed on-chain — a rebuild would just fail again
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return "landed";
      if (!st) return "not-found";
      return "unknown"; // processed-but-not-yet-confirmed — indeterminate, don't rebuild
    } catch {
      return "unknown"; // RPC hiccup — indeterminate, fail safe
    }
  };
  const first = await queryOnce();
  if (first !== "not-found") return first;
  // Give a lagging RPC backend a moment to catch up, then ask once more.
  // Still "not-found" after this is treated as genuinely absent — unchanged
  // behaviour for the actually-dropped case this function exists to detect.
  await new Promise((r) => setTimeout(r, 800));
  return queryOnce();
}

// ============================================================================
// Batch signing (market-launch wizard fast path)
// ============================================================================
//
// The primitives below let a caller build several INDEPENDENT transactions
// (each with its own recentBlockhash — they don't need to match, and in
// practice the keeper-cosign tx below is built server-side against its own
// blockhash), get them all signed in ONE wallet approval via
// `signAllTransactions` (falling back to N sequential `signTransaction`
// popups — never worse than today), then broadcast+confirm each one with the
// exact same polling semantics `sendTx` already uses. See
// hooks/useCreateMarket.ts's `attemptFreshBatchedLaunch` for the orchestration
// that uses these to collapse the fresh quick-launch flow from 12 tx
// approvals down to one.

/**
 * Build a Transaction with the same heap-frame + compute-budget instructions
 * `sendTx` prepends, plus the caller's instructions, blockhash, and fee payer.
 * Does NOT sign or send — the caller (the batch pipeline) owns both, since
 * signing happens once for the whole batch and keypair partial-signing must
 * happen AFTER the wallet signs (Privy embedded wallets can strip unknown
 * signatures added before their signing flow runs — mirrors the ordering
 * `sendTx` already uses for `signers`, see above).
 */
export function buildBatchTx(params: {
  instructions: TransactionInstruction[];
  computeUnits: number;
  priorityFeeMicroLamports: number;
  blockhash: string;
  feePayer: PublicKey;
}): Transaction {
  const { instructions, computeUnits, priorityFeeMicroLamports, blockhash, feePayer } = params;
  // PERC-8388: same defensive Lighthouse-injection filter sendTx applies.
  const cleanInstructions = instructions.filter(
    (ix) => ix.programId.toBase58() !== LIGHTHOUSE_PROGRAM_ID
  );
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }));
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }));
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFeeMicroLamports }));
  for (const ix of cleanInstructions) {
    tx.add(ix);
  }
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer;
  return tx;
}

/**
 * Sign N independent transactions with ONE wallet approval when the wallet
 * exposes `signAllTransactions` (wallet-adapter's native method, or Privy's
 * variadic `useSignTransaction().signTransaction` bridged the same way in
 * PrivyProviderClient.tsx). Falls back to N sequential `signTransaction`
 * popups when unavailable — identical total approval count to the
 * pre-batching flow, so this is never a regression.
 */
export async function signAllCompat(
  wallet: {
    signAllTransactions?: (txs: Transaction[]) => Promise<Transaction[]>;
    signTransaction?: (tx: Transaction) => Promise<Transaction>;
  },
  txs: Transaction[],
): Promise<Transaction[]> {
  if (wallet.signAllTransactions) {
    console.info(`[signAllCompat] batch-signing ${txs.length} txs in ONE approval`);
    return wallet.signAllTransactions(txs);
  }
  if (!wallet.signTransaction) {
    throw new Error("Wallet does not support signAllTransactions or signTransaction");
  }
  // Diagnosis breadcrumb: when users report "I still signed N times", this
  // line distinguishes "wallet path exposes no batch signing" (this branch,
  // one prompt per merged tx) from "old bundle / sequential resume flow"
  // (this function never runs at all there).
  console.warn(`[signAllCompat] wallet exposes no signAllTransactions — falling back to ${txs.length} sequential prompts`);
  const signed: Transaction[] = [];
  for (const tx of txs) {
    signed.push(await wallet.signTransaction(tx));
  }
  return signed;
}

/**
 * Broadcast an already fully-signed transaction and poll for confirmation —
 * the exact post-sign path `sendTx` uses for its `signTransaction` fallback
 * branch (raw send + `pollConfirmation`), extracted so the batch pipeline can
 * reuse identical confirmation semantics per-tx instead of re-implementing
 * polling. Does not retry on blockhash expiry — the batch pipeline's own
 * failure handling decides whether to rebuild + re-prompt (never re-broadcasts
 * a stale pre-signed tx, per the batch-launch expiry contract).
 */
export async function broadcastSignedTx(
  connection: Connection,
  signedTx: Transaction,
  opts: { skipPreflight?: boolean; onProgress?: (elapsedMs: number) => void } = {},
): Promise<string> {
  let signature: string;
  const wire = signedTx.serialize(); // a serialize error never left the browser
  try {
    signature = await sendSignedBytes(connection, wire, { skipPreflight: opts.skipPreflight ?? false });
  } catch (sendErr) {
    // Same semantics as sendTx's legacy send path: a send that may be on the wire is confirmed (the poll below
    // attaches the signature to any failure); a definite refusal throws the filtered extracted message, original
    // error kept as `cause`.
    if (!(signedTx.signature && sendMayHaveBroadcast(sendErr))) {
      throw new Error(buildSendErrorMessage(sendErr), { cause: sendErr });
    }
    signature = bs58.encode(signedTx.signature);
  }
  try {
    await pollConfirmation(connection, signature, opts.onProgress); // already broadcast: never aborted
  } catch (confirmErr) {
    // The tx WAS submitted (we have its signature) but confirmation failed —
    // attach the signature so a caller (the batch pipeline) can status-check it
    // before deciding to rebuild, instead of blindly re-broadcasting. Only the
    // send path above (a rejected tx) has no signature to attach.
    if (confirmErr && typeof confirmErr === "object") {
      try {
        (confirmErr as { signature?: string }).signature = signature;
      } catch {
        // Frozen/exotic error object — leave it; caller falls back to no-sig handling.
      }
    }
    throw confirmErr;
  }
  return signature;
}

/**
 * Confirm a signature someone else broadcast (a devnet airdrop) by polling its
 * status. `connection.confirmTransaction(sig)` waits on a websocket notification
 * and reports a timeout for a tx that landed when the notification is missed.
 */
export async function confirmSignatureByPolling(
  connection: Connection,
  signature: string,
  abortSignal?: AbortSignal,
): Promise<void> {
  await pollConfirmation(connection, signature, undefined, abortSignal);
}

/** UX WP-2 (principle 3): re-simulation backoff while waiting for the market, before any prompt. */
export const WAIT_DELAYS_MS = [1_500, 3_000, 5_000, 8_000, 12_000];

/**
 * Wrapper codes the keeper normally clears quickly (no duration is promised) (engine / oracle catching up) and the P2
 * matcher's stale-mark codes. Only a SimulationRefusal (the wallet was never opened) is waited on.
 */
const WAITABLE_WRAPPER = new Set<number>([WRAPPER_ERR.EngineStale, WRAPPER_ERR.EngineBStale, WRAPPER_ERR.EngineLockActive, WRAPPER_ERR.OracleStale, WRAPPER_ERR.OracleInvalid]);
const WAITABLE_MATCHER = new Set<number>([8002, 8003]);

export function isWaitableRefusal(e: unknown): e is SimulationRefusal {
  if (!(e instanceof SimulationRefusal) || e.code === null) return false;
  const ids = resolveDevnetProgramIds();
  if (e.programId === ids.wrapper) return WAITABLE_WRAPPER.has(e.code);
  if (e.programId === ids.matcher) return WAITABLE_MATCHER.has(e.code);
  return false;
}

/** The wait loop's decision for one refusal: re-simulate (true) or surface it now (false). */
export function waitOnRefusal(
  e: unknown,
  o: { attempt: number; waitDelaysMs: readonly number[]; keepWaiting: boolean; aborted: boolean; shouldWait?: (e: SimulationRefusal) => boolean },
): boolean {
  const exhausted = o.attempt >= o.waitDelaysMs.length && !(o.keepWaiting && o.waitDelaysMs.length > 0);
  if (!isWaitableRefusal(e) || exhausted || o.aborted) return false;
  return o.shouldWait === undefined || o.shouldWait(e);
}

/**
 * sendTx, but a refusal the market clears on its own (engine/oracle catching up) is
 * re-simulated on WAIT_DELAYS_MS instead of surfacing — the wallet opens as soon as the
 * simulation is green (self-heal / catch-up cranks re-planned each round). `onWaiting(true)`
 * while waiting ("Waiting for the latest price…"), `onWaiting(false)` when done either way.
 */
export async function sendTxWaiting(
  params: SendTxParams & {
    onWaiting?: (waiting: boolean) => void;
    waitDelaysMs?: readonly number[];
    /**
     * UX WP-3 (§3.3): keep re-simulating on the last delay after the schedule ends (the
     * ticket says "We'll keep trying" and offers Stop = `abortSignal`), instead of throwing.
     */
    keepWaiting?: boolean;
    /** Called once when the wait passes `longWaitMs` (default 30 s). */
    onWaitingLong?: () => void;
    longWaitMs?: number;
    /**
     * v2.2 QA Q-3: a waitable refusal is surfaced at once when this returns false (a resolved market, a price nobody
     * is pushing: lib/limits/price-stall.ts), instead of being re-simulated forever.
     */
    shouldWait?: (e: SimulationRefusal) => boolean;
    /**
     * v2.2 QA Q-7: total wait budget. A waitable refusal that has not cleared after this long is thrown as
     * WaitExhaustedError (the last refusal is its `cause`) instead of being re-simulated forever. Omitted = unbounded.
     */
    maxWaitMs?: number;
  },
): Promise<string> {
  const { onWaiting, waitDelaysMs = WAIT_DELAYS_MS, keepWaiting = false, onWaitingLong, longWaitMs = 30_000, shouldWait, maxWaitMs, ...rest } = params;
  let waited = 0;
  let saidLong = false;
  for (let i = 0; ; i++) {
    try {
      const sig = await sendTx(rest);
      if (i > 0) onWaiting?.(false);
      return sig;
    } catch (e) {
      if (!waitOnRefusal(e, { attempt: i, waitDelaysMs, keepWaiting, aborted: rest.abortSignal?.aborted === true, shouldWait })) {
        if (i > 0) onWaiting?.(false);
        // An abort that stopped sendTx before signing is the same stop, not an error.
        if (rest.abortSignal?.aborted && (isWaitableRefusal(e) || isTxCancelledError(e))) throw new WaitStoppedError();
        throw e;
      }
      if (waitBudgetSpent(waited, maxWaitMs)) {
        onWaiting?.(false);
        throw new WaitExhaustedError(e);
      }
      onWaiting?.(true);
      const delay = waitDelaysMs[Math.min(i, waitDelaysMs.length - 1)];
      const stopped = await abortableSleep(delay, rest.abortSignal);
      waited += delay;
      if (!saidLong && waited >= longWaitMs) {
        saidLong = true;
        onWaitingLong?.();
      }
      if (stopped) {
        onWaiting?.(false);
        throw new WaitStoppedError();
      }
    }
  }
}

/** True once the wait loop has used its budget (undefined budget = never). */
export function waitBudgetSpent(waitedMs: number, maxWaitMs: number | undefined): boolean {
  return maxWaitMs !== undefined && waitedMs >= maxWaitMs;
}

/** The bounded wait ended without the market clearing the refusal: nothing was sent. `cause` = the last refusal. */
export class WaitExhaustedError extends Error {
  constructor(cause: unknown) {
    super("Stopped waiting for the market after the time limit; nothing was sent.", { cause });
    this.name = "WaitExhaustedError";
  }
}

/** The user pressed Stop while the app was waiting for the market: nothing was sent. */
export class WaitStoppedError extends Error {
  constructor() {
    super("Stopped waiting for the market; nothing was sent.");
    this.name = "WaitStoppedError";
  }
}

/** Resolves true when `signal` aborted during the sleep. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(true);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve(true);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
