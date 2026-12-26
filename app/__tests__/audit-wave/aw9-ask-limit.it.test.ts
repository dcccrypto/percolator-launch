// @vitest-environment node
/** aw9-app-money-1226 (HIGH): "Close with your wallet" had no price limit on the chain, under a line that promised one. Real programs. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { askWorst } from "@/lib/engine/addons/seat/flow";
import { __forgetEntriesForTest, heldOf } from "@/lib/engine/addons/seat/entry";
import { planAskClose, planOf, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
/** a position, its close asked for as the page does it, and the token's price somewhere else 20 slots later */
async function crash(buys: boolean, to: bigint, how: "shown" | "portfolio") {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
  const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me }; await sitDown(s, 500n * U, U / 10n, buys);
  const send = (p: { instructions: unknown[]; signers: unknown[] }) => (deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok, seat = async () => (await po.readSeat(s.conn, pool, me))!, held = async () => heldOf((await readSeatView(s.ctx, pool, me))!);
  const worst = askWorst([PRICE], !buys)!, ask = how === "shown" ? await planAskClose({ ...base, worst }) : await planOf.close(base); expect(send(ask)).toBe(true);
  const signed = ask.instructions.at(-1)!.data.readBigUInt64LE(16), was = await held();
  for (let i = 0; i < 4; i++) s.w.tick(s.x, to, 5n);
  invalidateReads(); const sent = await planSettleClose(base).then(send, () => false); invalidateReads();
  return { signed, worst, was, now: await held(), asked: (await seat()).asked, sent };
}
describe.skipIf(!SDK)("a close asked by the wallet, and a price that falls away under it", () => {
  for (const [side, buys, far, near] of [["long", true, 60n, 95n], ["short", false, 140n, 105n]] as const) {
    for (const how of ["shown", "portfolio"] as const) it(`${side}, asked on the ${how === "shown" ? "market's page" : "portfolio"}: 40% away it stays open`, async () => {
      const r = await crash(buys, far * U, how); expect(r.signed).toBe(r.worst); expect(r.now).toBe(r.was); expect(r.was).not.toBe(0n);
    }, 60_000);
    it(`${side}: 5% away it is closed`, async () => { const r = await crash(buys, near * U, "shown"); expect(r).toMatchObject({ sent: true, now: 0n, asked: false }); }, 60_000);
  }
});
it("the limit: 10% past the worst of what is known, so that a market's price that is behind does not refuse every fill", () => {
  expect(askWorst([100n * U, 70n * U, 0n, undefined, null], false)).toBe(63n * U); expect(askWorst([100n * U, 130n * U], true)).toBe(143n * U); expect(askWorst([0n, null], true)).toBeNull(); expect(askWorst([1n], false)).toBe(1n);
});
