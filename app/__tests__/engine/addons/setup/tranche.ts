/**
 * DEPLOYMENT step for the Earn tranches (admin, signed by the funder = upgrade authority): InitTranche over Toly's PercolatorVault from the
 * Lean manifest (share mints owned by the tranche PDA, staging token account, PV receipt account, cfg), then a small seed deposit to the
 * junior side so the vault's PV receipt exists (its first deposit needs the receipt key to sign: users never hold it).
 * Copy of the setup block of earn-tranche/e2e/tranche-e2e.ts. Returns its part of the AddonDeployment manifest.
 */
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMintInstruction, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, mintTo,
} from "@solana/spl-token";
import { deploymentFromManifest, parsePvVault, PV_RECEIPT_SIZE } from "@percolator/lean";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { planTrancheDeposit } from "@/lib/engine/addons/earn/tranche";
import { TRANCHE_CFG_SIZE, deriveTranchePda, initTranche } from "@/lib/engine/addons/vendor/tranche";
import { retry, sleep, usd, type Stack } from "../harness";

export interface TrancheSetup { tranches: { program: string; cfg: string; label: string }[] }

export async function setupTranche(s: Stack, o: { seedJunior?: bigint; seniorTargetBps?: bigint; juniorMinBps?: bigint } = {}): Promise<TrancheSetup> {
  const { conn, funder } = s, TP = s.programs.earn_tranche.programId;
  const dep = deploymentFromManifest(s.leanManifest), vault = dep.vault!;
  const pv = parsePvVault(Buffer.from((await conn.getAccountInfo(vault.state, "confirmed"))!.data));
  const cfgKp = Keypair.generate(), sMint = Keypair.generate(), jMint = Keypair.generate(), receiptKp = Keypair.generate();
  const [pda, bump] = deriveTranchePda(TP, cfgKp.publicKey), staging = getAssociatedTokenAddressSync(dep.quoteMint, pda, true);
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  const send = (ixs: Parameters<Transaction["add"]>, signers: Keypair[]) =>
    retry(() => sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs), [funder, ...signers], { commitment: "confirmed" }));
  const mintIxs = async (m: Keypair) => [
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeMintInstruction(m.publicKey, 6, pda, null)];
  await send(await mintIxs(sMint), [sMint]); await send(await mintIxs(jMint), [jMint]);
  await send([createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, staging, pda, dep.quoteMint)], []);
  await send([
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: cfgKp.publicKey, lamports: await rent(TRANCHE_CFG_SIZE), space: TRANCHE_CFG_SIZE, programId: TP }),
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: receiptKp.publicKey, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: dep.programs.percolatorVault }),
    initTranche(TP, {
      cfg: cfgKp.publicKey, percolator: dep.programs.percolator, dex: dep.dex, quoteMint: dep.quoteMint, pvProgram: dep.programs.percolatorVault, pvVault: vault.state,
      pvReceipt: receiptKp.publicKey, seniorMint: sMint.publicKey, juniorMint: jMint.publicKey, pda, pvPortfolio: vault.portfolio, bump,
      seniorTargetBps: o.seniorTargetBps ?? 3000n, juniorMinBps: o.juniorMinBps ?? 2000n, withdrawDelay: pv.withdrawDelaySlots > 300n ? pv.withdrawDelaySlots : 300n,
    })], [cfgKp, receiptKp]);

  await send([createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, getAssociatedTokenAddressSync(jMint.publicKey, funder.publicKey), funder.publicKey, jMint.publicKey)], []); // keeps the seed deposit under the tx size limit
  // seed: the funder's own junior deposit through the same plan the app uses, with the receipt key (deployment only)
  const adapter = new LeanAdapter(conn, dep, memoryHints());
  const ctx = { conn, lean: adapter, dep: { tranches: [{ program: TP, cfg: cfgKp.publicKey }] } };
  const tok = (await retry(() => import("@solana/spl-token").then((m) => m.getOrCreateAssociatedTokenAccount(conn, funder, dep.quoteMint, funder.publicKey)))).address;
  await retry(() => mintTo(conn, funder, dep.quoteMint, tok, funder, usd(50)));
  for (let i = 0; ; i++) {
    try {
      const plan = await planTrancheDeposit(ctx, { ref: { program: TP, cfg: cfgKp.publicKey }, user: funder.publicKey, cls: "junior", amount: o.seedJunior ?? usd(10), seedReceipt: receiptKp });
      await send(plan.instructions as never, plan.signers);
      break;
    } catch (e) { if (i >= 4 || !/custom program error: 0x(7e|6a|7a)\b/i.test(String(e) + String((e as { logs?: string[] }).logs ?? ""))) throw e; await sleep(1000); }
  }
  return { tranches: [{ program: TP.toBase58(), cfg: cfgKp.publicKey.toBase58(), label: "Earn" }] };
}
