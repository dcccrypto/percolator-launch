/**
 * FeedRelay halt guard (audit: "halt does not stop opens until maxStaleness"). While the relay's halt bit is set, Core still accepts opens at the frozen
 * mark until the oracle ages past maxStaleness (Kernels.lean:956). The app refuses OPENS and size increases on a halted feed at once; reductions and
 * closes are never blocked. No validator.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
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

describe("rcTradeFlow: re-reads the relay halt bit on the send path", () => {
  const owner = k(), account = k(), cfgAddress = k(), relayProg = k(), relayCfg = k(), market = k();
  const input = (signed: bigint | null): LimitsInput => ({ ...fixtureLimits, cfg: { ...fixtureCfg, market }, taker: signed === null ? undefined : { signed, recSigned: signed } });
  async function run(signed: bigint | null, a: { buys: boolean; qty: bigint; reduceOnly?: boolean }, relay: { halt: number; owner?: PublicKey; market?: PublicKey } | null, failRelayRead = false) {
    const sent: bigint[] = [];
    const reads: string[] = [];
    const conn = {
      getSlot: async () => 1, // the old-price check asks for it beside the market: without it the mock left a rejected read behind
      getAccountInfo: async (key: PublicKey) => {
        reads.push(key.toBase58());
        if (failRelayRead) throw new Error("rpc down");
        if (!relay || !key.equals(relayCfg)) return null;
        return { data: relayCfgBytes(relay.market ?? market, relay.halt), owner: relay.owner ?? relayProg, lamports: 1, executable: false };
      },
    };
    const d = {
      ctx: { conn, lean: { findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" }, dep: { feedRelay: relayProg } } as never,
      wallet: { publicKey: owner } as never, sender: (async () => ({ signature: "sig" })) as never, sleep: async () => {},
    };
    const io = {
      read: (async () => ({ input: input(signed), marketAddress: market })) as never,
      plan: (async (_c: unknown, p: { qty: bigint }) => { sent.push(p.qty); return { label: "x", signers: [], instructions: [] }; }) as never,
    };
    const err = await rcTradeFlow(d as never, { cfgAddress, relayCfg, ...a }, io).then(() => null, (e: Error) => e);
    return { sent, err, reads };
  }
  it("halted: a flat open is refused with the halt line and nothing is sent", async () => {
    const r = await run(null, { buys: true, qty: 2n * U }, { halt: 1 });
    expect(r.err?.message).toBe(HALTED_LINE);
    expect(r.sent).toEqual([]);
  });
  it("halted: a size increase and a flip are refused", async () => {
    for (const r of [await run(5n * U, { buys: true, qty: 1n * U }, { halt: 1 }), await run(1n * U, { buys: false, qty: 3n * U }, { halt: 1 })]) {
      expect(r.err?.message).toBe(HALTED_LINE);
      expect(r.sent).toEqual([]);
    }
  });
  it("halted: a reduction and an exact close still go out", async () => {
    let r = await run(5n * U, { buys: false, qty: 2n * U }, { halt: 1 });
    expect(r.err).toBeNull(); expect(r.sent).toEqual([2n * U]);
    r = await run(-5n * U, { buys: true, qty: 5n * U }, { halt: 1 });
    expect(r.err).toBeNull(); expect(r.sent).toEqual([5n * U]);
  });
  it("halted: a reduce-only order larger than the position still goes out (the program clamps it to a close)", async () => {
    const r = await run(1n * U, { buys: false, qty: 3n * U, reduceOnly: true }, { halt: 1 });
    expect(r.err).toBeNull(); expect(r.sent).toEqual([3n * U]);
  });
  it("a reduction is not held up by a failed relay read", async () => {
    const r = await run(5n * U, { buys: false, qty: 2n * U }, { halt: 1 }, true);
    expect(r.err).toBeNull(); expect(r.sent).toEqual([2n * U]);
  });
  it("an open whose relay read fails is not sent (fails closed)", async () => {
    const r = await run(null, { buys: true, qty: 2n * U }, { halt: 0 }, true);
    expect(r.err).not.toBeNull(); expect(r.sent).toEqual([]);
  });
  it("not halted: the open goes out", async () => {
    const r = await run(null, { buys: true, qty: 2n * U }, { halt: 0 });
    expect(r.err).toBeNull(); expect(r.sent).toEqual([2n * U]);
  });
  it("a lookalike cfg (other owner, or another market) does not decide: the open goes out", async () => {
    expect((await run(null, { buys: true, qty: 2n * U }, { halt: 1, owner: k() })).sent).toEqual([2n * U]);
    expect((await run(null, { buys: true, qty: 2n * U }, { halt: 1, market: k() })).sent).toEqual([2n * U]);
  });
});
