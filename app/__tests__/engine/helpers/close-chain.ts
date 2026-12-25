/** Account bytes and test-run answers for the close path (lib/engine/addons/views/close.ts). */
import type { PublicKey } from "@solana/web3.js";
import { MktOff, PflOff, LegOff, MAGIC, PORTFOLIO_SIZE, MARKET_SIZE } from "@percolator/lean";

export const U = 1_000_000n, LONG = 1, SHORT = 2;
/** a trading account with (at most) one position; `raw` in Core's raw basis */
export function portfolioBytes(a: { dex: PublicKey; owner: PublicKey; market: PublicKey; side: number; raw: bigint; capital?: bigint; pending?: bigint }): Buffer {
  const b = Buffer.alloc(PORTFOLIO_SIZE); b.writeUInt32LE(MAGIC.PORTFOLIO, 0); a.dex.toBuffer().copy(b, PflOff.dex); a.owner.toBuffer().copy(b, PflOff.owner); b.writeBigUInt64LE(a.capital ?? 100_000n * U, PflOff.capital);
  if (a.raw > 0n || a.pending) { const l = PflOff.headerSize; b[l + LegOff.active] = 1; b[l + LegOff.side] = a.raw > 0n ? a.side : 0; b.writeBigUInt64LE(1n, l + LegOff.marketId); a.market.toBuffer().copy(b, l + LegOff.market); b.writeBigUInt64LE(a.raw, l + LegOff.rawBasis); if (a.pending) b.writeBigUInt64LE(a.pending, l + LegOff.posPnl); }
  return b;
}
export function marketBytes(a: { dex: PublicKey; mark?: bigint; last?: bigint; limit?: bigint; status?: number; oi?: bigint; raw?: bigint }): Buffer {
  const b = Buffer.alloc(MARKET_SIZE), oi = a.oi ?? 20n * U, raw = a.raw ?? 1n; b.writeUInt32LE(MAGIC.MARKET, 0); b[MktOff.status] = a.status ?? 0; b.writeBigUInt64LE(1n, MktOff.marketId); a.dex.toBuffer().copy(b, MktOff.dex);
  for (const [at, v] of [[MktOff.markPrice, a.mark ?? 100n * U], [MktOff.lastOracleSlot, a.last ?? 0n], [MktOff.maxStaleness, a.limit ?? 200n], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi * raw], [MktOff.rawBasisShort, oi * raw], [MktOff.adlLong, 1_000_000_000n / raw], [MktOff.adlShort, 1_000_000_000n / raw]] as const) b.writeBigUInt64LE(v, at);
  return b;
}
/** the node's answer to a test run: refused with `code`, or accepted with the account as it is afterwards */
export const testRun = (code: number | null, after?: Buffer, logs: string[] = []) => ({ value: code !== null ? { err: { InstructionError: [0, { Custom: code }] }, logs } : { err: null, logs, unitsConsumed: 1, accounts: [{ data: [(after ?? Buffer.alloc(0)).toString("base64"), "base64"] }] } });
