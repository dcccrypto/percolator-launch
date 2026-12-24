/**
 * Position NFT reads: the NFTs a wallet holds (token accounts of the wallet + one record lookup per candidate mint), and for each the
 * account behind it, from ONE batched account read. A value that could not be read is null (shown as "–"), never 0.
 */
import type { PublicKey } from "@solana/web3.js";
import { parsePortfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { custodyProgram } from "./plans";
import { listHeldPositions, type HeldPosition } from "./nft";

export interface PositionSummary {
  pos: HeldPosition;
  /** free collateral in the account behind the NFT, quote atoms */
  capital: bigint | null;
  /** margin held for its open trades */
  lockedMargin: bigint | null;
  /** open trades (legs that are not flat) */
  openTrades: number | null;
  /** the market of each open trade */
  markets: PublicKey[];
}

export async function readHeldPositions(ctx: AddonsContext, owner: PublicKey): Promise<PositionSummary[]> {
  const d = ctx.lean.deployment;
  const held = await listHeldPositions(ctx.conn, custodyProgram(ctx), owner, { percolator: d.programs.percolator, dex: d.dex });
  if (!held.length) return [];
  const infos = await ctx.conn.getMultipleAccountsInfo(held.map((h) => h.record.portfolio), "confirmed");
  return held.map((pos, i): PositionSummary => {
    const info = infos[i];
    try {
      if (!info || !info.owner.equals(d.programs.percolator)) throw new Error("not read");
      const p = parsePortfolio(info.data);
      const open = p.legs.filter((l) => l.side !== 0);
      return { pos, capital: p.capital, lockedMargin: p.totalLockedMm, openTrades: open.length, markets: open.map((l) => l.market) };
    } catch {
      return { pos, capital: null, lockedMargin: null, openTrades: null, markets: [] };
    }
  });
}
