// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, SIZE = U / 10n;
afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

/** the keeper stops, the pushers go on, and the token moves by `bps`. The trader asks for a close and finishes it alone */
async function finishAlone(bps: bigint, keeper = false, buys = true) {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
  const pool = s.x.keys, base = { ctx: s.ctx, pool, wallet: s.wallet.publicKey }, to = (PRICE * (10_000n + bps)) / 10_000n, send = deliver(s.w, [s.wallet]);
  const on = (slots: bigint) => (keeper ? s.w.tick(s.x, to, slots) : (s.w.warp(slots), s.w.post(s.x, to)));
  await sitDown(s, 500n * U, SIZE, buys);
  for (let i = 0; i < 20; i++) on(10n);
  const ask = await planAskClose(base); send(ask.instructions, ask.signers);
  for (let i = 0; i < 5; i++) on(5n);
  invalidateReads(); const was = s.w.mark(s.x) as bigint, p = await planSettleClose(base), steps = p.instructions.filter((x) => x.programId.equals(s.w.addons.feedRelay)).length;
  expect(send(p.instructions, p.signers) as { ok: boolean }).toMatchObject({ ok: true });
  invalidateReads(); const v = (await readSeatView(s.ctx, pool, base.wallet))!; expect(v.account.positions).toHaveLength(0);
  return { steps, was, now: s.w.mark(s.x) as bigint, worth: v.account.equity };
}
// note 57 of sdk-fix-1224: a close goes at the worse of the feed's price and the market's own, and that one stands still while no keeper runs
describe.skipIf(!SDK)("a close that its owner finishes while no keeper moves the market's own price", () => {
  it("up 4 %: the market's price is moved a step first, and the trader has that step", async () => {
    const x = await finishAlone(400n); expect(x.steps).toBe(1); expect(x.now).toBeGreaterThan(x.was);
    // bought at PRICE, sold at the market's price after the step (a dust of rounding aside)
    const gain = ((x.now - x.was) * SIZE) / U; expect(gain).toBeGreaterThan(50_000n);
    const still = await finishAlone(0n); expect(still.steps).toBe(0); expect(x.worth - still.worth).toBeGreaterThanOrEqual(gain - 10n);
  }, 90_000);
  it("a short when the token fell has the step too; whoever the step would hurt does not get it", async () => {
    const short = await finishAlone(-400n, false, false); expect(short.steps).toBe(1); expect(short.now).toBeLessThan(short.was);
    expect((await finishAlone(-400n)).steps).toBe(0); expect((await finishAlone(400n, false, false)).steps).toBe(0);
  }, 90_000);
  it("control: a keeper runs, nothing is added", async () => { expect((await finishAlone(0n, true)).steps).toBe(0); }, 60_000);
});
