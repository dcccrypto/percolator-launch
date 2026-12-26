// @vitest-environment node
/** The most that one press settles for others (held.ts FRONT, ALONE) fits into a transaction, in the heaviest form: brought up to date, cleared, and its record too. */
import { expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { claimResolved, clearDeadLeg, companions, resolveMarket } from "@percolator/lean";
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { ALONE, FRONT, syncRec } from "@/lib/engine/addons/held";

const k = () => Keypair.generate().publicKey, PO = companions.poolOrders, RC = companions.riskController;
const pool = { program: k(), cfg: k(), percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() } as never as Parameters<typeof PO.fresh>[0] & { program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rcPda: PublicKey }, me = k();
const cleared = (n: number, record: boolean): TransactionInstruction[] => Array.from({ length: n }, () => k()).flatMap((a) => [PO.fresh(pool, a), clearDeadLeg(pool.percolator, { market: pool.market, portfolio: a }), ...(record ? [syncRec(pool, a, k())] : [])]);
/** as lib/tx.ts sends it: three lines of the compute budget in front, one signature */
const bytes = (ixs: TransactionInstruction[]) => { const t = new Transaction({ feePayer: me, recentBlockhash: PublicKey.default.toBase58() }).add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }), ...ixs); try { return 1 + 64 + t.compileMessage().serialize().length; } catch { return 9_999; } };
it("on their own, and in front of a withdrawal of the liquidity", () => {
  const dest = k(), mint = k(), out = [createAssociatedTokenAccountIdempotentInstruction(me, dest, me, mint), PO.fresh(pool, pool.lpPortfolio), clearDeadLeg(pool.percolator, { market: pool.market, portfolio: pool.lpPortfolio }), resolveMarket(pool.percolator, { market: pool.market }), claimResolved(pool.percolator, { market: pool.market, portfolio: pool.lpPortfolio, place: 0 }),
    RC.lpWithdraw(pool.program, { cfg: pool.cfg, percolator: pool.percolator, dex: pool.dex, lpPortfolio: pool.lpPortfolio, rcPda: pool.rcPda, lpAuth: me, destTok: dest, mint, vault: k(), tokenProgram: k(), market: pool.market, amount: 1n })];
  const seen = { alone: bytes(cleared(ALONE, false)), aloneRecords: bytes(cleared(ALONE, true)), front: bytes([...cleared(FRONT, false), ...out]), frontRecords: bytes([...cleared(FRONT, true), ...out]) };
  for (const [what, n] of Object.entries(seen)) expect(n, `${what}: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(1_232);
});
