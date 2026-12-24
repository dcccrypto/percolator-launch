/**
 * AUDIT premainnet-audit M-4 (MEDIUM): a pure-reduce / close order from the RC panel carries no price limit AND no reduce-only flag.
 * The "reducing" decision is taken from a read before the wallet prompt (views/rc.ts rcTradeFlow). If the position is gone by the time the
 * transaction lands (liquidated, ADL, closed in another tab), the same order opens a NEW position of the same size at no limit.
 * Expected: a reducing order is sent with reduceOnly=true so the program refuses (1023) instead of opening.
 * Actual: reduceOnly is never set by any caller. This test FAILS on 65785b45.
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { NOTHING_TO_REDUCE, rcTradeFlow } from "@/lib/engine/addons/views/rc";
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

describe("rcTradeFlow: an order that opens any part is not reduce-only", () => {
  const cfgAddress = k(), owner = k(), account = k();
  const at = (signed: bigint): LimitsInput => ({ ...fixtureLimits, taker: { signed, recSigned: signed } });
  async function run(input: LimitsInput, a: { buys: boolean; qty: bigint; reduceOnly?: boolean }) {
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
  it("a flat account's order, an add to the same side, and a flip past the held size stay as the caller set them (not forced reduce-only)", async () => {
    for (const [held, buys, qty] of [[0n, true, 2n * U], [5n * U, true, 1n * U], [5n * U, false, 8n * U]] as const) {
      const sent = await run(at(held), { buys, qty });
      expect(sent[0].reduceOnly).toBeFalsy();
    }
  });
  it("a caller's own reduceOnly is kept when the order is larger than the position, and goes without a limit", async () => {
    expect(await run(at(5n * U), { buys: false, qty: 8n * U, reduceOnly: true })).toEqual([{ reduceOnly: true, limitPx: undefined }]);
  });
  it("reduceOnly with nothing to reduce (flat, or the same side): refused before the wallet is asked", async () => {
    for (const held of [0n, 5n * U]) await expect(run(at(held), { buys: true, qty: 2n * U, reduceOnly: true })).rejects.toThrow(NOTHING_TO_REDUCE);
  });
});
