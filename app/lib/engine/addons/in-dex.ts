import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "./context";
import { LeanAdapter, memoryHints } from "../lean";

/**
 * The same programs seen from the dex that money lies in: a seat, a pool's liquidity or a loss buffer from before the markets moved to another dex is read, closed and paid out from its
 * own vault. Every withdrawal goes through here with the dex that the account itself names.
 */
export function inDexOf(ctx: AddonsContext, dex: PublicKey): AddonsContext {
  const d = ctx.lean.deployment;
  return dex.equals(d.dex) ? ctx : { ...ctx, lean: new LeanAdapter(ctx.conn, { ...d, dex, markets: {} }, memoryHints()) };
}
