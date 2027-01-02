// @vitest-environment node
/** The numbers of a launch: what the program checks again at the price step (FeedRelay 983), and what the creator may choose. */
import { describe, it, expect } from "vitest";
import { companions } from "@percolator/lean";
import { capFits, choiceProblems, CAP_SHARE_BPS, maxOiFor, MIN_BUFFER, offeredLiquidity, SPREAD, TOKEN_TERMS, U } from "@/lib/engine/addons/token-launch/terms";
import { CORE_MAX_OI } from "@/lib/engine/addons/launcher/plans";

let seed = 7; const rnd = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n; };
describe("the terms", () => {
  it("are taken by the relay, with the longest price age it takes: an outage of our price servers must not let anybody end the markets early", () => {
    expect(companions.feedRelay.userTermsOk(TOKEN_TERMS)).toBe(true); expect(TOKEN_TERMS.maxStaleness).toBe(9_000n); expect(companions.feedRelay.userTermsOk({ ...TOKEN_TERMS, maxStaleness: 9_001n })).toBe(false);
  });
});
describe("the cap", () => {
  it("fits the feed's at its price and still after the price rose by 10 %, for any price and cap", () => {
    for (let i = 0; i < 2_000; i++) {
      const capUsd = BigInt(1 + rnd(1_000_000)) * U, price = 1n + BigInt(rnd(2_000_000_000)) * BigInt(1 + rnd(50)), oi = maxOiFor(capUsd, price); if (oi === 0n) continue;
      expect(capFits(oi, price, capUsd)).toBe(true); expect(oi <= CORE_MAX_OI).toBe(true); expect(capFits(oi, (price * 110n) / 100n, capUsd)).toBe(true); expect((oi * price) / U <= (capUsd * CAP_SHARE_BPS) / 10_000n).toBe(true);
    }
  });
  it("no price or no cap: no market; one contract over the cap does not fit", () => { expect(maxOiFor(0n, U)).toBe(0n); expect(maxOiFor(U, 0n)).toBe(0n); expect(capFits(10n * U, 100n * U, 1_000n * U)).toBe(true); expect(capFits(10n * U + 1n, 100n * U, 1_000n * U)).toBe(false); });
});
describe("the creator's choices", () => {
  const ok = { spreadBps: 100n, lpAmount: 1_000n * U, bufAmount: 200n * U };
  it("a spread of 1 % is the least, an empty buffer is refused, and the wallet must hold both sums", () => {
    expect(SPREAD.min).toBe(100n); expect(choiceProblems(ok, 1_200n * U)).toEqual([]); expect(choiceProblems({ ...ok, spreadBps: 99n })).toHaveLength(1); expect(choiceProblems({ ...ok, bufAmount: MIN_BUFFER - 1n })).toHaveLength(1);
    expect(choiceProblems(ok, 1_200n * U - 1n)).toHaveLength(1); expect(choiceProblems({ ...ok, lpAmount: 0n })).toHaveLength(1);
  });
  it("liquidity in which traders could hold nothing is refused before anything is paid; a launch that is on its way is finished with what it has", () => {
    for (const lpAmount of [1_500_000n, 100n * U - 1n]) expect(choiceProblems({ ...ok, lpAmount }, 1_200n * U)).toEqual(["Put in at least 100 USDC in your vault: with less, traders can hold next to nothing."]);
    expect(choiceProblems({ ...ok, lpAmount: 100n * U }, 1_200n * U)).toEqual([]); expect(offeredLiquidity(1_000)).toBe(100n * U);
    expect(choiceProblems({ ...ok, lpAmount: 60n * U }, 1_200n * U, false, true)).toEqual([]); expect(choiceProblems({ ...ok, lpAmount: 60n * U, bufAmount: 0n }, 1_200n * U, true)).toEqual([]);
  });
  it("a buffer that is in already is not asked for again", () => { expect(choiceProblems({ ...ok, bufAmount: 0n }, 1_000n * U, true)).toEqual([]); });
});
