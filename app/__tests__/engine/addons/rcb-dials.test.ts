// @vitest-environment node
/** RiskController option B: InitRisk / SetDials need 2 * tradeFeeBps <= spreadBps (Companions/RiskController.lean dialsOk), else 1023. Core's CreateMarket needs its own margin rules (103). */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { defaultDials, validateEnable, maxTradeFeeFor } from "@/lib/engine/addons/views/enable";
import { plainRcSetupRefusal } from "@/lib/engine/addons/views/rc";
import { PROGRAM_SENTENCES } from "@/lib/engine/program-errors";

const creator = Keypair.generate().publicKey;
const U = 1_000_000n;

/** the Lean dialsOk, transcribed (tieOk && ... && spread + util < im - mm && 2 * fee <= spread && launch/tier rules) */
function leanDialsOk(d: ReturnType<typeof defaultDials>, im: bigint, mm: bigint, fee: bigint): boolean {
  const lTier = im > 0n ? 1_000_000n / im : 0n;
  return companions.riskController.tieOk(d.lambdaBps, im, fee) && d.lambdaBps >= 1n && d.kinkBps < 10_000n && d.utilMaxBps <= 2000n &&
    im > mm && d.spreadBps + d.utilMaxBps < im - mm && 2n * fee <= d.spreadBps &&
    d.lLaunch >= 100n && d.lLaunch <= lTier && d.thr[0] >= 1n && d.thr[0] < d.thr[1] && d.thr[1] < d.thr[2] &&
    d.lLaunch <= d.lev[0] && d.lev[0] <= d.lev[1] && d.lev[1] <= d.lev[2] && d.lev[2] <= lTier;
}
const sweep: [bigint, bigint, bigint][] = [];
for (const im of [100n, 150n, 300n, 500n, 1000n, 2500n, 5000n, 10_000n]) for (const gap of [1n, 2n, 5n, 20n, 50n, 100n, 500n, 1000n, 4000n]) {
  if (gap >= im) continue;
  for (const fee of [1n, 5n, 10n, 25n, 100n]) sweep.push([im, im - gap, fee]);
}

describe("defaults satisfy RC B dialsOk whenever the market can be enabled at all", () => {
  it("fee 10 on im 300 / mm 250 (the soak bot's tight market): spread 20, accepted", () => {
    const m = { imBps: 300n, mmBps: 250n, tradeFeeBps: 10n }, d = defaultDials(m, creator);
    expect(d.spreadBps).toBe(20n);
    expect(leanDialsOk(d, 300n, 250n, 10n)).toBe(true);
    expect(validateEnable({ market: m, dials: d, lpAmount: 1000n * U, walletBalance: 10_000n * U })).toEqual([]);
  });
  it("sweep of (im, mm, fee): 2*fee <= spread, the client mirror agrees with the transcribed dialsOk, and a market that cannot satisfy it is named", () => {
    let feasible = 0, infeasible = 0;
    for (const [im, mm, fee] of sweep) {
      const m = { imBps: im, mmBps: mm, tradeFeeBps: fee }, d = defaultDials(m, creator);
      const rows = validateEnable({ market: m, dials: d, lpAmount: 1000n * U, walletBalance: 10_000n * U });
      const lean = leanDialsOk(d, im, mm, fee);
      expect(rows.length === 0, `mirror vs lean at im ${im} mm ${mm} fee ${fee}: ${rows.map((r) => r.name)}`).toBe(lean);
      if (fee <= maxTradeFeeFor(im, mm)) { feasible++; expect(lean, `default dials at im ${im} mm ${mm} fee ${fee}`).toBe(true); expect(2n * fee <= d.spreadBps).toBe(true); }
      else { infeasible++; expect(rows.map((r) => r.name), `named at im ${im} mm ${mm} fee ${fee}`).toContain("feeTooHighForMargin"); }
    }
    expect(feasible).toBeGreaterThan(40); expect(infeasible).toBeGreaterThan(20);
  });
  it("maxTradeFeeFor = floor((im - mm - 1) / 2) with no utilisation fee", () => {
    expect(maxTradeFeeFor(300n, 250n)).toBe(24n); expect(maxTradeFeeFor(1000n, 500n)).toBe(249n); expect(maxTradeFeeFor(300n, 299n)).toBe(0n); expect(maxTradeFeeFor(300n, 300n)).toBe(0n);
  });
  it("a creator-chosen spread below 2 * fee is named before any prompt", () => {
    const m = { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n };
    const rows = validateEnable({ market: m, dials: defaultDials(m, creator, { spreadBps: 19n }), lpAmount: 1000n * U, walletBalance: 10_000n * U });
    expect(rows.map((r) => r.name)).toContain("spreadBelowFee");
    expect(rows.find((r) => r.name === "spreadBelowFee")!.text).toMatch(/at least 0\.2%/);
  });
});

describe("plain messages for RC refusals 1036 and 1023", () => {
  it("1036: LP withdrawal while holder records are open on an active market", () => {
    const t = plainRcSetupRefusal(1036)!;
    expect(t).toMatch(/vault cannot be withdrawn from, and the risk settings cannot be lowered, while traders still have open positions/i); expect(t).toMatch(/\(1036\)$/);
  });
  it("1023 in a trade stays 'would not make it smaller'; in set-up / settings it is the settings refusal", () => {
    expect(PROGRAM_SENTENCES[1023]).toMatch(/would not make your position smaller/);
    const t = plainRcSetupRefusal(1023)!;
    expect(t).toMatch(/spread must be at least twice the market's trading fee/); expect(t).toMatch(/\(1023\)$/);
    expect(plainRcSetupRefusal(1036)).toMatch(/\(1036\)$/); expect(plainRcSetupRefusal(5)).toBeNull();
  });
});
