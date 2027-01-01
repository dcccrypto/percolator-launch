// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const sent = vi.hoisted(() => ({ plans: [] as unknown[], done: 0 }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({
  ...(await o<object>()),
  planProvide: async (_ctx: unknown, a: { lpAmount: bigint }) => ({ label: "add liquidity", signers: [], instructions: [], lpAmount: a.lpAmount }),
  sendDeposit: async (_d: unknown, _m: unknown, _l: string, plan: () => Promise<unknown>) => { sent.plans.push(await plan()); return "sig"; },
  depositDone: () => { sent.done++; },
}));

import { addLiquidityFlow, addLiquidityProblem, NOT_OPENED, NOT_YOURS } from "@/lib/engine/addons/views/add-liquidity";
import { MARKET_CLOSED } from "@/lib/engine/addons/views/enable";
import { FUNDING_STAYS } from "@/lib/engine/addons/launcher/token-costs";

const me = Keypair.generate().publicKey, other = Keypair.generate().publicKey, market = Keypair.generate().publicKey, u = 1_000_000n;
const chain = (over: Record<string, unknown> = {}) => ({ cfg: { lpAuth: me, lpPortfolio: other }, walletBalance: 100n * u, ...over }) as unknown as Parameters<typeof addLiquidityProblem>[0];

describe("adding liquidity to a running market", () => {
  it("says why it cannot", () => {
    expect(addLiquidityProblem(chain({ closed: true }), me, 5n * u)).toBe(MARKET_CLOSED);
    expect(addLiquidityProblem(chain({ closed: true, lpEquity: 5n * u }), me, 5n * u)).toBe("This market has closed, so nothing was sent. The USDC in your vault on it is under My markets.");
    expect(addLiquidityProblem(chain({ stays: true }), me, 5n * u)).toBe(FUNDING_STAYS);
    expect(addLiquidityProblem(chain({ cfg: null }), me, 5n * u)).toBe(NOT_OPENED);
    expect(addLiquidityProblem(chain(), other, 5n * u)).toBe(NOT_YOURS);
    expect(addLiquidityProblem(chain(), me, null)).toBe("Enter an amount");
    expect(addLiquidityProblem(chain(), me, 999_999n)).toBe("Add at least $1");
    expect(addLiquidityProblem(chain(), me, 101n * u)).toBe("Your wallet has 100 USDC");
    expect(addLiquidityProblem(chain(), me, 100n * u)).toBeNull();
  });
  const deps = { wallet: { publicKey: me }, ctx: {}, sleep: async () => {} } as never;
  it("sends one deposit of the amount", async () => {
    sent.plans.length = 0; sent.done = 0;
    await expect(addLiquidityFlow(deps, { market, amount: 7n * u }, async () => chain() as never)).resolves.toEqual({ signature: "sig" });
    expect(sent.plans).toEqual([expect.objectContaining({ lpAmount: 7n * u })]); expect(sent.done).toBe(1);
  });
  it("sends nothing when the read at the press does not allow it", async () => {
    sent.plans.length = 0;
    await expect(addLiquidityFlow(deps, { market, amount: 7n * u }, async () => chain({ closed: true }) as never)).rejects.toThrow(MARKET_CLOSED);
    expect(sent.plans).toEqual([]);
  });
});
