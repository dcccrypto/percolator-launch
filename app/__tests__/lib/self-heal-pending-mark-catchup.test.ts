// @vitest-environment node
/**
 * percolator-prog#852: a crank accrues at most max_accrual_dt_slots AND stops at a funding mark that activates
 * strictly inside its segment (AUTH_MARK / EWMA / hybrid markets). planCatchUp must count those stops, or the heal
 * ends "repair-did-not-help". It must also NOT pad: a crank at slot_last == now is refused 22 (prog test fundfix_6),
 * which reverts the whole transaction. Expected counts are the ones the program returns in
 * percolator-prog tests/fundfix_crank_pending_mark.rs (fundfix_1..5: 2,2,2,2,1 calls; fundfix_7: 3 calls).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import { observeCrankCalls, planCatchUp, planSelfHeal, readCrankStops } from "@/lib/self-heal";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { marketOffsets } from "@/lib/v22/market-offsets";
import { engineConfigOff, readV17MaxAbsFunding, V17_MAX_ABS_FUNDING_REL } from "@/lib/v17-engine-config";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { WRAPPER_ERR } from "@/lib/wrapper-errors";

const SOL = (JSON.parse(readFileSync(join(__dirname, "..", "fixtures/v22-fee-channel-2026-10-11.json"), "utf8")) as { markets: { SOL: { marketB64: string } } }).markets.SOL.marketB64;
const BASE = new Uint8Array(Buffer.from(SOL, "base64"));
const NOW = 600_000_000n;

beforeEach(() => __setDevnetV22ForTest(true));
afterEach(() => __setDevnetV22ForTest(null));

const DT = planCatchUp(BASE, NOW, 0).dtSlots!;

interface Opts { mode?: number; pending?: bigint | null; ewma?: bigint; maxAbs?: bigint }
/** The fixture with asset 0 `lag` slots behind NOW, in oracle `mode`, a mark pending at slotLast + pending, EWMA slot at slotLast + ewma. */
function market(lag: bigint, o: Opts = {}): { data: Uint8Array; slotLast: bigint } {
  const d = new Uint8Array(BASE);
  const dv = new DataView(d.buffer);
  const M = marketOffsets(d);
  const slotLast = NOW - lag;
  dv.setBigUint64(M.engineOff(0) + 41, slotLast, true);
  const w = M.wrapperOff(0);
  d[w] = o.mode ?? 3;
  dv.setBigUint64(w + 176, slotLast + (o.ewma ?? 0n), true);
  dv.setBigUint64(w + 440, o.pending === null ? 0n : 1_200_000n, true);
  dv.setBigUint64(w + 448, o.pending === null ? 0n : slotLast + (o.pending ?? 2n), true);
  return { data: d, slotLast };
}

describe("observeCrankCalls: the program's schedule", () => {
  it("no stop: ceil(lag / dt)", () => {
    expect(observeCrankCalls(1n, 31n, 50n, [])).toBe(1);
    expect(observeCrankCalls(1n, 502n, 500n, [])).toBe(2);
    expect(observeCrankCalls(31n, 31n, 50n, [])).toBe(0);
  });
  it("a mark pending strictly inside the segment: +1 (prog fundfix_1..4: 2 calls)", () => {
    expect(observeCrankCalls(1n, 31n, 50n, [2n])).toBe(2);
    expect(observeCrankCalls(1n, 501n, 500n, [2n])).toBe(2);
    expect(observeCrankCalls(1n, 11n, 20n, [2n])).toBe(2);
  });
  it("a mark activating AT now is not inside the segment: +0 (prog fundfix_5: 1 call)", () => {
    expect(observeCrankCalls(1n, 11n, 20n, [11n])).toBe(1);
  });
  it("a second, re-armed boundary: +2 (prog fundfix_7: 3 calls)", () => {
    expect(observeCrankCalls(1n, 31n, 50n, [2n, 5n])).toBe(3);
  });
});

describe("readCrankStops / planCatchUp on a v2.2 market", () => {
  it("fixture sanity: funding enabled, window > 10 slots", () => {
    expect(readV17MaxAbsFunding(BASE)).toBeGreaterThan(0n);
    expect(DT).toBeGreaterThan(10n);
  });
  it("no pending mark: k = ceil(lag/dt); a pending mark inside the lag: k + 1; two boundaries: k + 2", () => {
    const { data: none } = market(10n, { pending: null });
    expect(planCatchUp(none, NOW, 0)).toMatchObject({ k: 1 });
    const { data: one, slotLast } = market(10n, { pending: 2n });
    expect(readCrankStops(one, slotLast)).toEqual([slotLast + 2n]);
    expect(planCatchUp(one, NOW, 0)).toMatchObject({ k: 2, beyondCap: false });
    const { data: two } = market(10n, { pending: 2n, ewma: 5n });
    expect(planCatchUp(two, NOW, 0)).toMatchObject({ k: 3 });
  });
  it("mark activating at NOW, a non-managed mode, max_abs 0, or the flag off: no extra crank (an extra one reverts the tx)", () => {
    expect(planCatchUp(market(10n, { pending: 10n }).data, NOW, 0).k).toBe(1);
    expect(planCatchUp(market(10n, { mode: 0 }).data, NOW, 0).k).toBe(1);
    const z = market(10n, { pending: 2n });
    new DataView(z.data.buffer).setBigUint64(engineConfigOff(z.data)! + V17_MAX_ABS_FUNDING_REL, 0n, true);
    expect(readV17MaxAbsFunding(z.data)).toBe(0n);
    expect(planCatchUp(z.data, NOW, 0).k).toBe(1);
    __setDevnetV22ForTest(false);
    expect(readCrankStops(market(10n, { pending: 2n }).data, NOW - 10n)).toEqual([]);
  });
});

describe("planSelfHeal: AUTH_MARK pending mark inside the lag (red with the old ceil(lag/dt) plan)", () => {
  const programId = new PublicKey(resolveDevnetProgramIds().wrapper);
  const marketPk = Keypair.generate().publicKey;
  const lp = Keypair.generate().publicKey;
  const cranker = Keypair.generate().publicKey;
  const userIx = new TransactionInstruction({ programId, keys: [], data: Buffer.from([10]) });
  const lock = { InstructionError: [2, { Custom: WRAPPER_ERR.EngineLockActive }] };

  /** Program model: each crank ends at min(slot + dt, now) or at the pending slot strictly inside; a crank with nothing to accrue is refused. */
  function run(cranks: number, slotLast: bigint, pending: bigint | null): { slot: bigint; refused: boolean } {
    let slot = slotLast;
    let p = pending;
    for (let i = 0; i < cranks; i++) {
      if (slot >= NOW) return { slot, refused: true };
      const cap = slot + DT;
      const end = cap < NOW ? cap : NOW;
      if (p !== null && p > slot && p < end) { slot = p; p = null; } else slot = end;
    }
    return { slot, refused: false };
  }
  const sim = (slotLast: bigint, pending: bigint | null) => async (ixs: TransactionInstruction[]) => {
    const n = ixs.filter((ix) => ix.data[0] === 5).length;
    const r = run(n, slotLast, pending);
    return { err: r.refused ? { InstructionError: [0, { Custom: WRAPPER_ERR.EngineNonProgress }] } : r.slot === NOW ? null : lock };
  };

  it("the planned count clears the lag; the old count (ceil) would not", async () => {
    const { data, slotLast } = market(10n, { pending: 2n });
    expect(run(1, slotLast, slotLast + 2n).slot).toBeLessThan(NOW); // old plan: 1 crank, still behind
    const r = await planSelfHeal(
      { programId, market: marketPk, instructions: [userIx], computeUnits: 200_000, catchUp: { cranker, portfolio: lp } },
      { readMarket: async () => ({ data, slot: NOW }), simulate: sim(slotLast, slotLast + 2n) },
    );
    expect(r.outcome).toBe("repaired");
    expect(r.catchUpCranks).toBe(2);
    expect(run(r.catchUpCranks ?? 0, slotLast, slotLast + 2n)).toEqual({ slot: NOW, refused: false });
  });
  it("no pending mark: still exactly ceil(lag/dt) cranks (a padded crank would be refused 22)", async () => {
    const { data, slotLast } = market(10n, { pending: null });
    const r = await planSelfHeal(
      { programId, market: marketPk, instructions: [userIx], computeUnits: 200_000, catchUp: { cranker, portfolio: lp } },
      { readMarket: async () => ({ data, slot: NOW }), simulate: sim(slotLast, null) },
    );
    expect(r.outcome).toBe("repaired");
    expect(r.catchUpCranks).toBe(1);
  });
});
