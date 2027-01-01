/**
 * A market that has ended under a launcher config that keeps the stakers' part of the fees (percolator-lean companions/docs/market-end.md).
 * That part is not in the loss buffer: the Launcher holds it, and a staker takes their share of it with Launcher op 10 `Leave`, in the same call
 * as their shares of the buffer. While something is held, one base unit stays in the market's fee account. The vendored SDK does not know it yet.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

/** `kept`: what is held for the stakers once the fees that wait are split. `unsplit`: those fees; they are split first, then a share can be taken. `keptAt`: the account that holds it; none while nothing is held */
export interface AtEnd { record: PublicKey; cfg: PublicKey; keptAt?: PublicKey; kept: bigint; unsplit: bigint }

/** what stays in the market's fee account while `kept` is held: no fees to split */
export const keptMark = (kept: bigint): bigint => (kept === 0n ? 0n : 1n);

/** the part of the kept fees that `shares` of `total` take with them, rounded down, as the program does it */
export const feeShare = (at: AtEnd | undefined, shares: bigint, total: bigint): bigint => (at && total > 0n ? (at.kept * shares) / total : 0n);

/** said when the fees that wait could not be paid out, and the program would refuse the way out until they are */
export const FEES_FIRST = "The fees that wait in this market have to be paid out first, and that could not be done just now. Nothing was sent. Press again in a moment.";

/** Launcher op 10. `shares` of the receipt leave the loss buffer with their part of the kept fees; 0 = all shares of a stake that is used up in the buffer. `least`: the least the buffer itself pays. `keptAt`: the record's; while nothing is held, the account the payout in front claims into */
export function leaveIx(program: PublicKey, a: { cfg: PublicKey; record: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; splitPda: PublicKey; mint: PublicKey; dexVault: PublicKey; tokenProgram: PublicKey; insuranceModule: PublicKey; bufPool: PublicKey; receipt: PublicKey; owner: PublicKey; dest: PublicKey; keptAt: PublicKey; shares: bigint; least: bigint }): TransactionInstruction {
  const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false }), w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  const data = Buffer.alloc(17), v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  data[0] = 10; v.setBigUint64(1, a.shares, true); v.setBigUint64(9, a.least, true);
  return new TransactionInstruction({
    programId: program,
    keys: [r(a.cfg), w(a.record), r(a.percolator), r(a.dex), w(a.market), r(a.splitPda), r(a.mint), w(a.dexVault), r(a.tokenProgram), r(a.insuranceModule), w(a.bufPool), w(a.receipt), { pubkey: a.owner, isSigner: true, isWritable: false }, w(a.dest), w(a.keptAt)],
    data,
  });
}
