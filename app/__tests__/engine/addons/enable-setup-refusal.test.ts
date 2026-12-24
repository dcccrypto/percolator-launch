// @vitest-environment node
/** a refused set-up step keeps its code; 1023 gets the spread wording only at InitRisk, 1036 names both causes */
import { describe, it, expect, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { EngineRefusal } from "@/lib/engine/send";
import type { AddonFlowDeps } from "@/lib/engine/addons/context";

vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/context")>()), runPlan: vi.fn(async () => { throw new EngineRefusal(1023, "badParams", "step"); }) }));

import { enableTradingFlow } from "@/lib/engine/addons/views/enable";
import { RC_REFUSAL_TEXT, plainRcSetupRefusal } from "@/lib/engine/addons/views/rc";

const k = () => Keypair.generate().publicKey;
const creator = k(), U = 1_000_000n;
const M = { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n };
const run = (stage: string) => {
  const read = async () => ({ stage, cfg: stage === "no-risk" ? null : { lpAuth: creator }, cfgAddress: k(), rc: { lpPortfolio: k(), rxLong: k(), rxShort: k() }, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 5000n * U });
  const d = { ctx: {}, wallet: { publicKey: creator } } as unknown as AddonFlowDeps;
  return enableTradingFlow(d, { market: k(), creator, lpAmount: 1000n * U }, { read: read as never, paused: false }).catch((e) => e as EngineRefusal);
};

describe("set-up refusal wording", () => {
  it("1023 at InitRisk: the spread wording, code kept", async () => {
    const e = await run("no-risk");
    expect(e).toBeInstanceOf(EngineRefusal); expect(e.code).toBe(1023);
    expect(e.name_).toMatch(/spread must be at least twice the market's trading fee/); expect(e.name_).toMatch(/\(1023\)$/);
  });
  it("1023 at another step (adding liquidity): generic wording, no spread claim", async () => {
    const e = await run("no-liquidity");
    expect(e).toBeInstanceOf(EngineRefusal); expect(e.code).toBe(1023);
    expect(e.name_).not.toMatch(/spread/); expect(e.name_).toMatch(/\(1023\)$/);
  });
  it("1036 text covers both the LP withdraw and a settings change", () => {
    for (const t of [RC_REFUSAL_TEXT[1036], plainRcSetupRefusal(1036)!]) { expect(t).toMatch(/withdrawn/); expect(t).toMatch(/risk settings cannot be lowered/); }
  });
});
