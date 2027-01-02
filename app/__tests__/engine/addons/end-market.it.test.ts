// @vitest-environment node
/**
 * "End the market and leave" on the REAL programs, pressed as on the page: planOf.end through runPlan and sendPlan. Only the network below them is replaced (real-world.ts).
 * A market whose pushers are gone for good (0 of 3), on no list and on the page's list; one that can have a price again; and one that a stranger wants to end. How to run: way-out-walk.it.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }), sent: [] as number[][] }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: { data: Uint8Array }[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); net.sent.push(a.instructions.map((i) => i.data[0]!)); return "sig"; } }));
import { STATUS, type Portfolio } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { readLeft } from "@/components/lean/addons/ClosedSeats";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { whyNot, PRICE_IS_BACK } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown, walletOf } from "./real-world";

async function setUp() {
  __clearProofsForTest(); net.sent = [];
  const s = await realWorld(), { w, x, wallet, ctx, conn } = s, me = wallet.publicKey; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  const account = await sitDown(s, 1_000n * U, 5n * U); net.send = deliver(w, [wallet]);
  const list = async () => { invalidateReads(); return (await readLeft(ctx, me, new Set())).left[0]!; }, page = async () => { invalidateReads(); return waysHere((await readSeatView(ctx, x.keys, me))!, { address: x.market, coreState: w.market(x.market) }, null); };
  const press = async (step: Step) => { invalidateReads(); try { await runPlan({ ctx, wallet: walletOf(me), sleep: async () => {} }, "x", () => planOf[step]({ ctx, pool: x.keys, wallet: me })); return "sent"; } catch (e) { return whyNot(e); } };
  const open = () => (w.portfolio(account) as Portfolio).legs.some((l) => l.rawBasis > 0n);
  return { ...s, me, account, list, page, press, open, conn };
}
afterEach(() => vi.restoreAllMocks());
describe.skipIf(!SDK)("a market that nobody prices any more", () => {
  it("on no list: asked once in vain, then it can be ended, and everything comes out", async () => {
    const { w, x, list, press, open } = await setUp(); w.warp(10_500n);
    expect((await list()).steps[0]).toBe("close"); expect(await press("close")).toBe("sent"); w.warp(200n);
    expect((await list()).steps).toContain("end"); expect(await press("end")).toBe("sent"); expect(w.market(x.market).status).toBe(STATUS.WINDDOWN); expect(open()).toBe(false);
    expect(net.sent.at(-1)!.filter((op) => op === 14)).toHaveLength(1);
    w.warp(5n); expect((await list()).steps).toEqual(["take"]); expect(await press("take")).toBe("sent"); expect(await list()).toBeUndefined();
  }, 120_000);
  it("on the page's list: it says for how long the market can still get a price, and only then offers it", async () => {
    const { w, x, page, press, open } = await setUp(); w.warp(10_500n);
    const first = await page(); expect(first.steps[0]).toBe("close"); expect(first.endIn).toBeGreaterThan(200_000n); expect(await press("close")).toBe("sent"); w.warp(200n);
    const now = await page(); expect(now.steps).toEqual(["again", "cancel"]); expect(now.endIn).toBeGreaterThan(200_000n);
    w.warp(now.endIn!); const then = await page(); expect(then.endIn).toBeUndefined(); expect(then.steps).toContain("end"); expect(await press("end")).toBe("sent"); expect(open()).toBe(false); expect(w.market(x.market).status).toBe(STATUS.WINDDOWN);
    w.warp(5n); expect(await press("take")).toBe("sent");
  }, 120_000);
  it("the pushers are back when it is pressed: nothing is ended and nothing sent, and the close goes the usual way", async () => {
    const { w, x, desk, list, press, open } = await setUp(); w.warp(10_500n); await press("close"); w.warp(200n); expect((await list()).steps).toContain("end"); const sent = net.sent.length;
    w.post(x, desk.price); // a new price is in the feed; nobody has sent it on to the market yet, so its own price is as old as before
    expect(await press("end")).toBe(PRICE_IS_BACK); expect(net.sent).toHaveLength(sent); expect(w.market(x.market).status).toBe(STATUS.ACTIVE);
    expect(await press("again")).toBe("sent"); w.warp(20n); w.post(x, desk.price); w.warp(1n); expect(await press("finish")).toBe("sent"); expect(open()).toBe(false); expect(w.market(x.market).status).toBe(STATUS.ACTIVE);
  }, 120_000);
  it("a market with a young price, and somebody without a position: no such transaction is made", async () => {
    const { press, open } = await setUp(); expect(await press("end")).toBe(PRICE_IS_BACK); expect(open()).toBe(true); expect(net.sent).toEqual([]);
    const t = await setUp(); t.w.warp(10_500n); await t.press("close"); t.w.warp(200n); await t.press("end"); t.w.warp(5n); const sent = net.sent.length; expect(await t.press("end")).toBe(PRICE_IS_BACK); expect(net.sent).toHaveLength(sent);
  }, 120_000);
});
