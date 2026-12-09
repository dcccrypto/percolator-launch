/**
 * Devnet v2.1 (P2b Earn allocation, Q1 of the #526 coordinator decisions): trades on a BOUND market
 * carry a tag 103 `VaultLpAllocate` in front, so the vault LP's capital (and with it growth's
 * `N_cap`) follows Earn's deposits. A recall (tag 98) leaves a market under-allocated only until
 * the next 103.
 *
 * Safety rules, all pinned by tests:
 *  - flag-gated: with `NEXT_PUBLIC_DEVNET_V21` unset nothing is ever built;
 *  - only RISK-INCREASING trades carry it. A close or reduce never does, so a 103 that refuses
 *    (100: a senior draw outstanding, impaired, no room) can never block an exit;
 *  - sim-gated: the 103 is simulated alone first and kept only when it passes. "No room" is a
 *    normal state (the market is already allocated up to alpha), not an error to show;
 *  - and if it still refuses (100) when the whole transaction is checked, the trade is rebuilt
 *    without it once (`isAllocateRefusal`).
 *  - D16 (v2.2): on a market with a leverage guard the 103 is preceded by the guard poke (tag 124 op 4, NAV-sampling tail),
 *    as the keeper does before every allocation, so the guard samples NAV before Earn's capital moves. The pair is
 *    simulated together and the poke is dropped (never the trade) unless it passes.
 */
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { deriveLpBackingLedger } from "@percolatorct/sdk";
import { decodeLpVaultRegistryBound, decodeLpVaultRegistryDomain, decodeVaultLpState } from "@/lib/limits/decode";
import { deriveLpVaultRegistryPda, deriveVaultLpState } from "@/lib/limits/p3-ix";
import { extractErrorCode } from "@/lib/errorMessages";
import { WRAPPER_ERR_V21 } from "./wrapper-errors";
import { isDevnetV21Enabled } from "./flag";
import { withMarketTailsV22 } from "@/lib/v22/market-tails";
import { buildVaultLpAllocateIx } from "./sdk";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { buildLevGuardPokeIx, levGuardExists } from "@/lib/v22/lev-guard";

/** The order grows the taker's exposure (an open, add or flip). A close or reduce is false. */
export function isRiskIncreasing(beforeQ: bigint | null, signedSizeQ: bigint): boolean {
  if (signedSizeQ === 0n) return false;
  if (beforeQ === null) return true; // unknown position: treat as opening (a close is known, by its position)
  if (beforeQ === 0n) return true;
  const after = beforeQ + signedSizeQ;
  if (after === 0n) return false;
  if ((beforeQ > 0n) !== (after > 0n)) return true; // flip
  return (after < 0n ? -after : after) > (beforeQ < 0n ? -beforeQ : beforeQ);
}

export interface AllocatePrefixDeps {
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">;
  /** Simulate `ixs` as the fee payer; resolves to `null` when it passes (refusal otherwise). */
  simulate: (ixs: TransactionInstruction[]) => Promise<{ err: unknown; rpcFailed: boolean }>;
}

/**
 * J10 r2 (one simulation on the hot path): the prefix `planAllocatePrefix` would keep when every one of its simulations passes
 * (`[poke, 103]` on a guarded v2.2 market, else `[103]`), built from the same reads but WITHOUT simulating. The caller puts it in
 * front of the order and lets the order's own gate simulation judge the whole list: a green gate means each instruction passed in
 * the order it is signed, which is what the separate simulations checked. Any refusal of that list falls back to
 * `planAllocatePrefix` (the serial, simulated plan) before anything is signed (hooks/useTrade.ts). Never throws; [] = no prefix.
 * The reads are memoised per market for ALLOCATE_CANDIDATE_TTL_MS so the confirm screen can warm them; a stale read can only make
 * the gate refuse (then the serial plan reads afresh), never sign something the gate did not pass.
 */
export const ALLOCATE_CANDIDATE_TTL_MS = 15_000;
const candidateReads = new Map<string, { at: number; p: Promise<{ ix: TransactionInstruction; lpPortfolio: PublicKey } | null> }>();

function readAllocateIx(
  deps: Pick<AllocatePrefixDeps, "connection">,
  p: { programId: PublicKey; market: PublicKey; cranker: PublicKey },
  now: () => number,
): Promise<{ ix: TransactionInstruction; lpPortfolio: PublicKey } | null> {
  const k = `${p.programId.toBase58()}|${p.market.toBase58()}|${p.cranker.toBase58()}`;
  const hit = candidateReads.get(k);
  if (hit && now() - hit.at <= ALLOCATE_CANDIDATE_TTL_MS) return hit.p;
  const run = (async () => {
    const registry = deriveLpVaultRegistryPda(p.programId, p.market);
    const vaultLpState = deriveVaultLpState(p.programId, p.market);
    const [ri, si] = await deps.connection.getMultipleAccountsInfo([registry, vaultLpState], "confirmed");
    if (!ri || !si || !ri.owner.equals(p.programId) || !si.owner.equals(p.programId)) return null;
    const rd = new Uint8Array(ri.data);
    if (decodeLpVaultRegistryBound(rd) !== true) return null;
    const domain = decodeLpVaultRegistryDomain(rd);
    if (domain === null) return null;
    const st = decodeVaultLpState(new Uint8Array(si.data));
    if (!st) return null;
    const lpPortfolio = new PublicKey(st.lpPortfolio);
    const built = buildVaultLpAllocateIx({
      programId: p.programId, cranker: p.cranker, market: p.market, registry, vaultLpState, lpPortfolio,
      ledger: deriveLpBackingLedger(p.programId, p.market, domain)[0],
      siblingLedger: deriveLpBackingLedger(p.programId, p.market, domain ^ 1)[0],
    });
    const [ix] = await withMarketTailsV22(deps.connection, p.programId, [built]);
    return { ix, lpPortfolio };
  })();
  run.catch(() => candidateReads.delete(k));
  candidateReads.set(k, { at: now(), p: run });
  return run;
}

/** Warm the candidate's reads (the confirm screen opened). Fire and forget. */
export function prewarmAllocateCandidate(
  deps: Pick<AllocatePrefixDeps, "connection">,
  p: { programId: PublicKey; market: PublicKey; cranker: PublicKey },
  now: () => number = Date.now,
): void {
  if (!isDevnetV21Enabled()) return;
  readAllocateIx(deps, p, now).catch(() => {});
}

export async function allocatePrefixCandidate(
  deps: Pick<AllocatePrefixDeps, "connection">,
  p: { programId: PublicKey; market: PublicKey; cranker: PublicKey; beforeQ: bigint | null; signedSizeQ: bigint },
  now: () => number = Date.now,
): Promise<TransactionInstruction[]> {
  if (!isDevnetV21Enabled()) return [];
  if (!isRiskIncreasing(p.beforeQ, p.signedSizeQ)) return [];
  try {
    const r = await readAllocateIx(deps, p, now);
    if (!r) return [];
    if (!isDevnetV22Enabled()) return [r.ix];
    if (!(await levGuardExists(deps.connection, p.programId, p.market))) return [r.ix];
    return [buildLevGuardPokeIx(p.programId, p.market, p.cranker, r.lpPortfolio), r.ix];
  } catch {
    return [];
  }
}

/** Test hook. */
export function __resetAllocateCandidateReads(): void {
  candidateReads.clear();
}

export async function planAllocatePrefix(
  deps: AllocatePrefixDeps,
  p: {
    programId: PublicKey;
    market: PublicKey;
    cranker: PublicKey;
    /** The taker's signed position BEFORE the order (null = unread). */
    beforeQ: bigint | null;
    signedSizeQ: bigint;
  },
): Promise<TransactionInstruction[]> {
  if (!isDevnetV21Enabled()) return [];
  if (!isRiskIncreasing(p.beforeQ, p.signedSizeQ)) return [];
  try {
    const registry = deriveLpVaultRegistryPda(p.programId, p.market);
    const vaultLpState = deriveVaultLpState(p.programId, p.market);
    const [ri, si] = await deps.connection.getMultipleAccountsInfo([registry, vaultLpState], "confirmed");
    if (!ri || !si || !ri.owner.equals(p.programId) || !si.owner.equals(p.programId)) return [];
    const rd = new Uint8Array(ri.data);
    if (decodeLpVaultRegistryBound(rd) !== true) return [];
    const domain = decodeLpVaultRegistryDomain(rd);
    if (domain === null) return [];
    // The bound LP portfolio is recorded in the vault-LP state.
    const st = decodeVaultLpState(new Uint8Array(si.data));
    if (!st) return [];
    const built = buildVaultLpAllocateIx({
      programId: p.programId,
      cranker: p.cranker,
      market: p.market,
      registry,
      vaultLpState,
      lpPortfolio: new PublicKey(st.lpPortfolio),
      ledger: deriveLpBackingLedger(p.programId, p.market, domain)[0],
      siblingLedger: deriveLpBackingLedger(p.programId, p.market, domain ^ 1)[0],
    });
    // v2.2: a market with a bond tranche needs it at [9] (registry bond flag). Apply the SAME tails the send path applies
    // BEFORE the gate, else the gate simulation fails (NotEnoughAccountKeys) and the prefix is silently dropped. The
    // choke point is idempotent (it never appends a tranche that is already there), so the send does not double it.
    // Flag off: returned unchanged, no RPC.
    const [ix] = await withMarketTailsV22(deps.connection, p.programId, [built]);
    const sim = await deps.simulate([ix]);
    if (sim.rpcFailed || sim.err) return []; // no verdict, or "no room / drawing / impaired": not needed now
    return await withGuardPoke(deps, p, new PublicKey(st.lpPortfolio), ix);
  } catch {
    return [];
  }
}

/** D16: `[poke, 103]` on a guarded v2.2 market when the pair simulates clean; otherwise `[103]`. Never throws. */
async function withGuardPoke(
  deps: AllocatePrefixDeps,
  p: { programId: PublicKey; market: PublicKey; cranker: PublicKey },
  lpPortfolio: PublicKey,
  allocate: TransactionInstruction,
): Promise<TransactionInstruction[]> {
  if (!isDevnetV22Enabled()) return [allocate];
  try {
    if (!(await levGuardExists(deps.connection, p.programId, p.market))) return [allocate];
    const pair = [buildLevGuardPokeIx(p.programId, p.market, p.cranker, lpPortfolio), allocate];
    const sim = await deps.simulate(pair);
    return sim.rpcFailed || sim.err ? [allocate] : pair;
  } catch {
    return [allocate];
  }
}

/** The wrapper refused the allocation (Custom 100). Only tag 103 raises it. */
export function isAllocateRefusal(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err ?? "");
  return extractErrorCode(msg) === WRAPPER_ERR_V21.VaultLpAllocateRefused;
}
