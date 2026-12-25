/** The wallet's way to end resting orders on the chain: it works with every price server away. Same shape as planAskClose in plans.ts. */
import type { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import type { Pool } from "./orders";
import { readSeat } from "./read";

type Base = { ctx: AddonsContext; pool: Pool; wallet: PublicKey };
/** `which`: "all" ends every order of the seat and starts the next 64 numbers; or the numbers of single orders */
export async function planCancelResting(a: Base & { which: "all" | readonly bigint[] }): Promise<EnginePlan> {
  const { address, seat } = await readSeat(a.ctx, a.pool, a.wallet);
  if (!seat) throw new Error("You have no account in this market.");
  return { label: a.which === "all" ? "cancel all stops and limits" : "cancel an order on the chain", signers: [], instructions: [companions.poolOrders.cancelResting(a.pool, { seat: address, signer: a.wallet, restBase: seat.restBase, which: a.which })] };
}
