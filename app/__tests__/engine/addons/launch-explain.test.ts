// @vitest-environment node
import { describe, expect, it } from "vitest";
import { leverageFor, leverageSteps, launchDials, LEVERAGE_CHOICES, openMoney } from "@/lib/engine/addons/token-launch/explain";
import { liveTarget, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { choiceProblems, choicesOf } from "@/lib/engine/addons/token-launch";

const U = 1_000_000n, split = { protocolBps: 2_000n, bufferBps: 1_200n, liquidityBps: 0n };
/** the app's copy of RiskController.liveTarget on a healthy market that has had time to rise */
const onChain = (lpEquity: bigint, cap?: bigint) => {
  const d = launchDials(cap);
  return liveTarget({ cfg: { ...d, lTier: 500n, repSlot: 0n, repDepth: 0n, badDebtSlot: 0n }, market: { status: 0, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }, lpEquity, nowSlot: 1n } as unknown as LimitsInput).target;
};

describe("leverage as the form says it", () => {
  it("says what the program's rule gives for any liquidity and any cap", () => {
    for (const cap of [undefined, 200n, 300n, 500n]) {
      for (const usd of [1n, 100n, 1_000n, 4_999n, 5_000n, 5_001n, 19_999n, 20_000n, 99_999n, 100_000n, 2_000_000n]) {
        expect([cap, usd, leverageFor(usd * U, launchDials(cap))]).toEqual([cap, usd, onChain(usd * U, cap)]);
      }
      for (const s of leverageSteps(launchDials(cap)).slice(1)) expect(leverageFor(s.from - 1n, launchDials(cap))).toBeLessThan(s.x100);
    }
  });
  it("is 2x at first, 3x from $5,000, 5x from $20,000, and no step that changes nothing", () => {
    expect(leverageSteps(launchDials())).toEqual([{ from: 0n, x100: 200n }, { from: 5_000n * U, x100: 300n }, { from: 20_000n * U, x100: 500n }]);
    expect(LEVERAGE_CHOICES).toEqual([200n, 300n, 500n]);
    expect(leverageSteps(launchDials(200n))).toEqual([{ from: 0n, x100: 200n }]);
  });
  it("a cap outside 2x to the margin's 5x is refused before any wallet prompt, and survives a reload", () => {
    const c = { spreadBps: 100n, lpAmount: 1_000n * U, bufAmount: 200n * U };
    expect(choiceProblems({ ...c, maxLevX100: 300n })).toEqual([]);
    expect(choiceProblems({ ...c, maxLevX100: 1_000n })).toEqual(["The highest leverage must be between 2× and 5×."]);
    expect(choicesOf({ chose: { spreadBps: "100", lpAmount: "1", bufAmount: "2", maxLevX100: "300" } })?.maxLevX100).toBe(300n);
    expect(choicesOf({ chose: { spreadBps: "100", lpAmount: "1", bufAmount: "2" } })).toEqual({ spreadBps: 100n, lpAmount: 1n, bufAmount: 2n });
  });
});

describe("what one trader opening a position is worth to the creator", () => {
  it("$100 at 1% spread: $1 spread, $0.10 fee twice, $0.136 to claim", () => {
    expect(openMoney(100n * U, 100n, split)).toEqual({ spread: U, fee: 100_000n, poolFee: 100_000n, claim: 136_000n, buffer: 24_000n, intoLiquidity: 0n, net: 1_036_000n });
  });
  it("with a part for the liquidity, that part counts in what the creator is ahead", () => {
    expect(openMoney(100n * U, 100n, { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n })).toEqual({ spread: U, fee: 100_000n, poolFee: 100_000n, claim: 32_000n, buffer: 32_000n, intoLiquidity: 96_000n, net: 1_028_000n });
  });
  it("is the chain's own split of a $120 open (devnet, market 2Jki: 240000 waiting)", () => {
    const m = openMoney(120n * U, 100n, split);
    expect(m.fee + m.poolFee).toBe(240_000n);
  });
});
