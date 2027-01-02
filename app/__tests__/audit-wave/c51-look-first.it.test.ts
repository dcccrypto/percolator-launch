// @vitest-environment node
/**
 * c51: when somebody made the pool smaller straight in Core, the price of a token's market stands still until the loss up to then is written down by a look at the pool. A price update that this app
 * sends has the look right before it, so its first one moves the price. On the REAL programs, through the app's own plan. The cut itself is stood in for by what it leaves behind: a record of the last look
 * that says the pool held more than it holds now (the real cut: the SDK's hunt/r31-c51.test.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { __clearProofsForTest, planCrankRelay } from "@/lib/engine/addons/views/rc";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
const PRICE = 100n * U + 37n, SEEN = 1n << 62n, LONG = SEEN | (1n << 63n), WORD = 416;
afterEach(() => { vi.restoreAllMocks(); });
describe.skipIf(!SDK)("a price update after the pool was cut in Core", () => {
  for (const buys of [true, false]) for (const up of [true, false]) it(`a ${buys ? "long" : "short"} is open and the token goes ${up ? "up" : "down"}: without the look the price stands, with the app's own update it moves`, async () => {
    const s = await realWorld("user", PRICE), { w, x } = s, k = x.keys; __clearProofsForTest(); await sitDown(s, 500n * U, 2n * U, buys); const send = deliver(w, [s.wallet]);
    const word = () => BigInt(w.data(k.cfg).readBigUInt64LE(WORD)), held = 3n * U, d = w.data(k.cfg); d.writeBigUInt64LE((buys ? SEEN : LONG) | held, WORD); w.setData(k.cfg, k.program, d); // the pool is on the other side: 2 held, 3 at the last look
    w.warp(5n); w.post(x, (PRICE * (up ? 101n : 99n)) / 100n); const was = w.mark(x) as bigint, plan = await planCrankRelay(s.ctx, { cfg: x.relayCfg }); expect(plan.instructions).toHaveLength(2); expect([...plan.instructions[0]!.data]).toEqual([21]); expect(plan.signers).toEqual([]);
    send(plan.instructions.slice(1), []); expect(w.mark(x), "a bare update").toBe(was); expect(word()).toBe((buys ? SEEN : LONG) | held);
    w.warp(1n); expect(send(plan.instructions, [])).toMatchObject({ ok: true }); if (up) expect(w.mark(x)).toBeGreaterThan(was); else expect(w.mark(x)).toBeLessThan(was);
    expect(word() & ((1n << 62n) - 1n)).toBe(2n * U);
  }, 60_000);
});
