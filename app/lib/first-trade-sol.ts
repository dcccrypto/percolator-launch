import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { rentSol } from "@/lib/rent";
import { portfolioAccountLen } from "@/lib/v22/layout";

/**
 * v22dev item 18: the SOL a wallet needs for its FIRST trade on a market: the new portfolio account's rent (about
 * 0.0545 SOL at v2.2's 10,607 bytes) plus a buffer for fees, priority fees and a collateral token account's rent.
 * The faucet prompt and the "already has enough SOL" check used a flat 0.05 SOL, below the rent alone, so a wallet with
 * 0.05 to 0.06 SOL was never prompted and still could not open.
 */
export const FIRST_TRADE_SOL_BUFFER = 0.01;

export function firstTradeMinSolLamports(): number {
  return Math.ceil((rentSol(portfolioAccountLen()) + FIRST_TRADE_SOL_BUFFER) * LAMPORTS_PER_SOL);
}
