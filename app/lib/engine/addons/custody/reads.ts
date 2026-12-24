/**
 * Position NFT reads: the NFTs a wallet holds (token accounts of the wallet + one record lookup per candidate mint), and for each the account behind
 * it, from ONE batched account read. The value of a position (with its lazy PnL) is read on demand by the sale (`snapshotPosition`).
 */
import type { PublicKey } from "@solana/web3.js";
import { listHeldPositions, parsePortfolio, type HeldPosition } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { custodyProgram } from "./plans";

export interface PositionSummary {
  pos: HeldPosition;
  /** free collateral in the account behind the NFT, quote atoms */
  capital: bigint;
  /** margin held for its open trades */
  lockedMargin: bigint;
  /** open trades (legs that are not flat) */
  openTrades: number;
  /** the market of each open trade */
  markets: PublicKey[];
}

export async function readHeldPositions(ctx: AddonsContext, owner: PublicKey): Promise<PositionSummary[]> {
  const d = ctx.lean.deployment;
  const held = await listHeldPositions(ctx.conn, custodyProgram(ctx), owner, { percolator: d.programs.percolator, dex: d.dex });
  if (!held.length) return [];
  const infos = await ctx.conn.getMultipleAccountsInfo(held.map((h) => h.record.portfolio), "confirmed");
  return held.flatMap((pos, i): PositionSummary[] => {
    const info = infos[i];
    if (!info) return [];
    const p = parsePortfolio(Buffer.from(info.data));
    const open = p.legs.filter((l) => l.sideName !== "flat" && l.rawBasis > 0n);
    return [{ pos, capital: p.capital, lockedMargin: p.totalLockedMm, openTrades: open.length, markets: open.map((l) => l.market) }];
  });
}
