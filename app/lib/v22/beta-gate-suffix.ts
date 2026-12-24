/**
 * v22dev item 14 part B PREP: the beta-gate account suffixes (out/dev-gate-abi.md §5, DRAFT until the gate council).
 * Pure builders, NOT wired into any instruction yet. The wiring (Deposit, Withdraw, TradeCpi after LevGuard, Earn/LP/bond
 * deposits, first trade) is a separate needs-council PR after the ABI freezes.
 *
 * §5: gate accounts go at the VERY END of the account list (after any matcher tail and after a LevGuard): the gate PDA,
 * then one allowlist entry per checked signer. The program recognises them by address and strips them. Exits never need
 * them; a Withdraw SHOULD carry them so the wallet's deposit room is released.
 */
import { TransactionInstruction, type AccountMeta, type PublicKey } from "@solana/web3.js";
import { betaAllowPda, betaGatePda } from "./beta-gate";

export type BetaGateIxKind =
  | "init-market" // gate (ro); signer must be the gate admin
  | "deposit" // gate (w), entry(owner) (w): allowlist + wallet cap + global cap, counters += amount
  | "withdraw" // gate (w), entry(owner) (w): never refused; releases room
  | "lp-deposit" // gate, entry(signer): allowlist only (DepositToLpVault, DepositJuniorTranche, BondDeposit)
  | "trade-cpi" // gate, entry(taker): checked only when the taker opens (TradeCpi, BatchTradeCpi, EvictAndTradeCpi)
  | "trade-nocpi"; // gate, entry(a), entry(b)

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({ pubkey, isSigner: false, isWritable });

export function betaGateSuffix(programId: PublicKey, kind: BetaGateIxKind, wallets: readonly PublicKey[]): AccountMeta[] {
  const gate = betaGatePda(programId);
  switch (kind) {
    case "init-market":
      return [meta(gate, false)];
    case "deposit":
    case "withdraw":
      if (wallets.length !== 1) throw new Error(`beta gate ${kind}: exactly one owner`);
      return [meta(gate, true), meta(betaAllowPda(programId, wallets[0]), true)];
    case "lp-deposit":
    case "trade-cpi":
      if (wallets.length !== 1) throw new Error(`beta gate ${kind}: exactly one signer`);
      return [meta(gate, false), meta(betaAllowPda(programId, wallets[0]), false)];
    case "trade-nocpi":
      if (wallets.length !== 2) throw new Error("beta gate trade-nocpi: both signers");
      return [meta(gate, false), ...wallets.map((w) => meta(betaAllowPda(programId, w), false))];
  }
}

/** A copy of `ix` with the suffix appended LAST (§5). Never mutates `ix`. */
export function withBetaGateSuffix(ix: TransactionInstruction, suffix: readonly AccountMeta[]): TransactionInstruction {
  return new TransactionInstruction({ programId: ix.programId, keys: [...ix.keys, ...suffix], data: ix.data });
}
