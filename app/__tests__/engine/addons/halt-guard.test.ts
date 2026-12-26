/**
 * FeedRelay halt guard (audit: "halt does not stop opens until maxStaleness"). While the relay's halt bit is set, Core still accepts opens at the frozen
 * mark until the oracle ages past maxStaleness (Kernels.lean:956). The app refuses OPENS and size increases on a halted feed at once; reductions and
 * closes are never blocked. No validator.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { tradeGate, HALTED_LINE } from "@/lib/engine/addons/views/quote";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits, fixtureCfg } from "./limits-fixture";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const F = companions.feedRelay;

/** a 352 B RelayCfg as the program writes it: magic "FRLY", version, mode 1, the halt byte at 7, the market at 232 */
function relayCfgBytes(market: PublicKey, halt: number, mode = 1): Buffer {
  const b = Buffer.alloc(F.RELAY_CFG_SIZE);
  b.writeUInt32LE(0x594c5246, 0);
  b[4] = F.RELAY_VERSION; b[5] = 1; b[6] = mode; b[7] = halt;
  market.toBuffer().copy(b, 232);
  return b;
}

describe("tradeGate: a halted feed blocks opens, never reductions", () => {
  const at = (signed: bigint | null): LimitsInput => ({ ...fixtureLimits, taker: signed === null ? undefined : { signed, recSigned: signed } });
  it("flat open and size increase: blocked with the halt line", () => {
    expect(HALTED_LINE).toMatch(/halted/);
    expect(tradeGate(at(null), true, 2n * U, false, false, true)).toEqual({ quote: null, block: HALTED_LINE });
    expect(tradeGate(at(5n * U), true, 1n * U, false, true, true).block).toBe(HALTED_LINE);
    expect(tradeGate(at(-5n * U), false, 1n * U, false, true, true).block).toBe(HALTED_LINE);
  });
  it("flip (opens the other side): blocked", () => {
    expect(tradeGate(at(1n * U), false, 3n * U, false, true, true).block).toBe(HALTED_LINE);
  });
  it("partial reduce and exact close: not blocked", () => {
    expect(tradeGate(at(5n * U), false, 2n * U, false, true, true).block).toBeNull();
    expect(tradeGate(at(5n * U), false, 5n * U, false, true, true).block).toBeNull();
    expect(tradeGate(at(-5n * U), true, 5n * U, false, true, true).block).toBeNull();
  });
  it("not halted: unchanged (an open gets its quote)", () => {
    const g = tradeGate(at(null), true, 2n * U, false, false, false);
    expect(g.block).toBeNull(); expect(g.quote).not.toBeNull();
  });
});

