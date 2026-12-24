'use client';

import { assertOpensAllowed } from "@/lib/maintenance";
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEVNET_PROGRAM_IDS } from "@/lib/program-ids";
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { useWalletCompat, useConnectionCompat } from '@/hooks/useWalletCompat';
import {
  deriveStakePool,
  deriveStakeVaultAuth,
  deriveDepositPda,
  encodeStakeDeposit,
  depositAccounts,
} from '@percolatorct/sdk';
import { STAKE_POOL_SIZE_V1, decodeStakePoolV1 } from '@/hooks/useStakePool';
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
} from '@solana/spl-token';
import { sendTx } from '@/lib/tx';
import { withWritableStaker } from '@/lib/stake-staker-meta';
import { stakeErrorMessage } from '@/lib/earnErrors';
import { getConfig } from '@/lib/config';
import { assertDepositWithinBalance, readTokenBalance } from '@/lib/deposit-guard';
import { invalidateWalletBalance } from '@/lib/wallet-balance-invalidation';

export interface StakeDepositPoolParams {
  /** The slab (market) address this pool belongs to. Used for PDA derivation. */
  slabAddress: string;
  /** SPL mint for pool collateral (USDC). */
  collateralMint: string;
}

/**
 * Standalone hook for depositing into a stake pool by explicit pool params.
 * Unlike `useStakeDeposit`, this does NOT depend on SlabProvider or useParams —
 * it is safe to use on the /stake overview page where the user selects a pool
 * from a list rather than navigating to a per-market URL.
 *
 * Usage:
 * ```tsx
 * const { deposit, loading, error } = useStakeDepositByPool({
 *   slabAddress: pool.slabAddress,
 *   collateralMint: pool.collateralMint,
 * });
 * await deposit(1_000_000n); // 1 USDC (6 decimals)
 * ```
 */
export function useStakeDepositByPool({ slabAddress, collateralMint }: StakeDepositPoolParams) {
  const { connection } = useConnectionCompat();
  const wallet = useWalletCompat();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflightRef = useRef(false);

  // Reset UI state when the selected pool changes so stale loading/error
  // indicators from a previous pool don't bleed through. Do NOT touch
  // inflightRef.current — the in-flight guard must stay intact until the
  // deposit's finally block clears it.
  useEffect(() => {
    setError(null);
    setLoading(false);
  }, [slabAddress, collateralMint]);

  const deposit = useCallback(
    async (amount: bigint) => {
      if (inflightRef.current) throw new Error('Stake deposit already in progress');
      inflightRef.current = true;
      setLoading(true);
      setError(null);

      try {
        assertOpensAllowed(); // v22dev item 15: maintenance pauses opens/deposits only
        if (!wallet.publicKey || !wallet.signTransaction) {
          throw new Error('Wallet not connected');
        }
        if (!slabAddress || !collateralMint) {
          throw new Error('Pool not selected');
        }
        if (amount <= 0n) {
          throw new Error('Deposit amount must be greater than zero');
        }

        const slabPk = new PublicKey(slabAddress);
        const collMintPk = new PublicKey(collateralMint);

        // Validate slab exists on-chain (P-CRITICAL-3: network check)
        // Do NOT wrap in try/catch — RPC errors must propagate to prevent silent bypass of network guard.
        const slabInfo = await connection.getAccountInfo(slabPk);
        if (!slabInfo) {
          throw new Error('Market not found on current network. Please switch networks in your wallet and refresh.');
        }

        // Stake pools are owned by this deployment's vault program (getConfig().vaultProgramId),
        // NOT the SDK's default stake program id. Derive all PDAs against the correct program.
        const stakeProgramId = new PublicKey(
          (getConfig() as { vaultProgramId?: string }).vaultProgramId
          ?? DEVNET_PROGRAM_IDS.stake
        );

        // Derive all PDAs
        const [pool] = deriveStakePool(slabPk, stakeProgramId);
        const [vaultAuth] = deriveStakeVaultAuth(pool, stakeProgramId);
        const [depositPda] = deriveDepositPda(pool, wallet.publicKey, stakeProgramId);

        // Fetch pool account to get lpMint and vault addresses
        const poolInfo = await connection.getAccountInfo(pool);
        if (!poolInfo || poolInfo.data.length < STAKE_POOL_SIZE_V1) {
          throw new Error('Stake pool not initialized for this market. Contact admin.');
        }

        // Defense-in-depth: validate pool account owner matches stake program.
        // The pool is a PDA so an attacker cannot substitute a malicious account,
        // but this guards against edge cases in test environments or network misconfigs.
        if (!poolInfo.owner.equals(stakeProgramId)) {
          throw new Error('Stake pool account owner mismatch — possible network misconfiguration.');
        }

        // Decode the fields needed (lpMint, vault) via decodeStakePoolV1 — offsets
        // are identical across the retired 352-byte and deployed 392-byte layouts
        // (see STAKE_POOL_SIZE_V1 comment in useStakePool.ts).
        const { lpMint, vault, slab: poolSlab } = decodeStakePoolV1(poolInfo.data);
        // percolator-stake #290 (v18.2): the ix carries the pool's wrapper market
        // (`pool.slab`) as a trailing account, and the program rejects any key other
        // than pool.slab. The pool PDA is derived from slabPk, so these must agree;
        // fail here with a clear message rather than on-chain.
        if (!poolSlab.equals(slabPk)) {
          throw new Error('Stake pool belongs to a different market (pool.slab mismatch).');
        }

        // Get or create user's collateral ATA
        const userCollateralAta = await getAssociatedTokenAddress(collMintPk, wallet.publicKey);

        // Never build a stake deposit above the wallet's collateral balance.
        assertDepositWithinBalance(amount, await readTokenBalance(connection, userCollateralAta));

        // Get or create user's LP ATA
        const userLpAta = await getAssociatedTokenAddress(lpMint, wallet.publicKey);

        const instructions: TransactionInstruction[] = [];

        // Create collateral ATA if needed
        const collAtaInfo = await connection.getAccountInfo(userCollateralAta);
        if (!collAtaInfo) {
          instructions.push(
            createAssociatedTokenAccountInstruction(
              wallet.publicKey,
              userCollateralAta,
              wallet.publicKey,
              collMintPk,
            ),
          );
        }

        // Create LP ATA if needed
        const lpAtaInfo = await connection.getAccountInfo(userLpAta);
        if (!lpAtaInfo) {
          instructions.push(
            createAssociatedTokenAccountInstruction(
              wallet.publicKey,
              userLpAta,
              wallet.publicKey,
              lpMint,
            ),
          );
        }

        // Build stake deposit instruction
        const data = Buffer.from(encodeStakeDeposit(amount));
        const keys = withWritableStaker(depositAccounts({
          user: wallet.publicKey,
          pool,
          userCollateralAta,
          vault,
          lpMint,
          userLpAta,
          vaultAuth,
          depositPda,
          slab: poolSlab,
        }));

        instructions.push(
          new TransactionInstruction({
            programId: stakeProgramId,
            keys,
            data,
          }),
        );

        const sig = await sendTx({ connection, wallet, instructions });
        // The wallet's collateral just left it: /stake's Balance / MAX re-read it.
        invalidateWalletBalance();
        return sig;
      } catch (e) {
        // #26: the plain line, never the raw simulation JSON / program logs (kept in the console).
        console.warn('[stake] transaction failed:', e);
        setError(stakeErrorMessage(e));
        throw e;
      } finally {
        inflightRef.current = false;
        setLoading(false);
      }
    },
    [connection, wallet, slabAddress, collateralMint],
  );

  return { deposit, loading, error };
}
