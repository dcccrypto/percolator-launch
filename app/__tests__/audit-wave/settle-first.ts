/** what the page of a creator offers in front of "Withdraw" in a market that has ended: "Settle open positions", as long as it is there. The liquidity as the page shows it after that */
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { EnginePlan } from "@/lib/engine/types";
import { planSettleOthers, readLiquidity, type LiquidityState } from "@/lib/engine/addons/views/lp-withdraw";
import { invalidateReads } from "@/lib/engine/poll";

export async function settleFirst(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }, send: (p: EnginePlan) => boolean | Promise<boolean>): Promise<{ st: LiquidityState; presses: number }> {
  for (let presses = 0; ; presses++) {
    invalidateReads(); const st = await readLiquidity(ctx, a); if (!st.ends.left || !st.ends.settles || presses > 40) return { st, presses };
    if (!(await send(await planSettleOthers(ctx, a)))) return { st, presses };
  }
}
