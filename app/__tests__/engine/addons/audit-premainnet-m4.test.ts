/**
 * AUDIT premainnet-audit M-4 (MEDIUM): a pure-reduce / close order from the RC panel carries no price limit AND no reduce-only flag.
 * The "reducing" decision is taken from a read before the wallet prompt (views/rc.ts rcTradeFlow). If the position is gone by the time the
 * transaction lands (liquidated, ADL, closed in another tab), the same order opens a NEW position of the same size at no limit.
 * Expected: a reducing order is sent with reduceOnly=true so the program refuses (1023) instead of opening.
 * Actual: reduceOnly is never set by any caller. This test FAILS on 65785b45.
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

describe("rcTradeFlow: a reducing order must be reduce-only", () => {
  const cfgAddress = k(), owner = k(), account = k();
  const at = (signed: bigint): LimitsInput => ({ ...fixtureLimits, taker: { signed, recSigned: signed } });
  async function run(input: LimitsInput, a: { buys: boolean; qty: bigint }) {
    const sent: Array<{ reduceOnly?: boolean; limitPx?: bigint }> = [];
    const d = {
      ctx: { lean: { findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" }, dep: {} } as never,
      wallet: { publicKey: owner } as never, sender: (async () => ({ signature: "sig" })) as never, sleep: async () => {},
    };
    const io = { read: (async () => ({ input, marketAddress: k() })) as never,
      plan: (async (_c: unknown, p: { reduceOnly?: boolean; limitPx?: bigint }) => { sent.push({ reduceOnly: p.reduceOnly, limitPx: p.limitPx }); return { label: "x", signers: [], instructions: [] }; }) as never };
    await rcTradeFlow(d as never, { cfgAddress, ...a }, io);
    return sent;
  }
  it("sell 5 of a +5 long: reduceOnly true (else a vanished position turns the order into a fresh 5 short with no limit)", async () => {
    const sent = await run(at(5n * U), { buys: false, qty: 5n * U });
    expect(sent[0].limitPx).toBeUndefined();        // by design (documented in r3-followup F1/F2)
    expect(sent[0].reduceOnly).toBe(true);           // FAILS: undefined
  });
  it("buy 2 of a -5 short: reduceOnly true", async () => {
    const sent = await run(at(-5n * U), { buys: true, qty: 2n * U });
    expect(sent[0].reduceOnly).toBe(true);
  });
});
