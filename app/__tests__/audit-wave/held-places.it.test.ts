// @vitest-environment node
/**
 * Who has a place in a market is found wherever in the account that place is (held.ts readCrowd). In the closed dex, the only one this app runs on, every account has its one market at place 0:
 * the first row shows that nobody can open another kind there. The reader does not lean on it: the rows after it put the place of somebody who stays away further back, on the real programs.
 *   LEAN_SDK=<percolator-sdk/lean> LEAN_ELF_DIR=<dir> LEAN_ADDON_ELF_DIR=<dir> LEAN_ORDERS_ELF_DIR=<dir> npx vitest run __tests__/audit-wave/held-places.it.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { LEG_SIZE, PORTFOLIO_HEADER_SIZE, PORTFOLIO_SIZE, companions, initPortfolio, startWindDown } from "@percolator/lean";
import { readCrowd } from "@/lib/engine/addons/held";
import { closedDexOf } from "@/lib/engine/closed-dex";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { settleFirst } from "./settle-first";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
const forget = () => { invalidateReads(); __clearProofsForTest(); forgetScans(); };
afterEach(() => { forget(); vi.restoreAllMocks(); });

/** the account as it is, its first place moved to `place`; what stands in front is another market's, or nothing */
const moved = (data: Uint8Array, place: number, front: "nothing" | "another market"): Buffer => {
  const b = Buffer.from(data), at = (i: number) => PORTFOLIO_HEADER_SIZE + i * LEG_SIZE, leg = Buffer.from(b.subarray(at(0), at(1))); if (!place) return b;
  b.fill(0, at(0), at(1)); leg.copy(b, at(place)); if (front === "another market") Keypair.generate().publicKey.toBuffer().copy(b, at(0) + 16); return b;
};
async function scene(place: number, front: "nothing" | "another market" = "nothing") {
  forget(); const s = await realWorld("user", PRICE), { w, x, desk, conn } = s, market = () => w.market(x.market); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const absent = Keypair.generate(); w.fund(absent.publicKey); const theirs: PublicKey = await sitDown({ ...s, wallet: absent }, 1_000n * U, 10n * U); await sitDown(s, 1_000n * U, 9n * U, false);
  const goal = 80n * U; for (let i = 0; i < 300 && market().markPrice !== goal; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = cur - step < goal ? goal : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; }
  const raw = (await conn.getAccountInfo(theirs))!; w.setData(theirs, raw.owner, moved(raw.data, place, front)); let lists = 0;
  const real = conn.getProgramAccounts.bind(conn); (conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = (...a: Parameters<typeof real>) => {
    if (a[0].equals(w.programs.percolator)) { lists++; return real(...a); }
    // the pool's records name the seats, and so the place would not matter: this one has none, as an account that is no seat
    return real(...a).then((l) => (place ? l.filter((q) => q.account.data.length !== RC.REC_SIZE || !RC.parseTakerRec(Buffer.from(q.account.data)).portfolio.equals(theirs)) : l));
  };
  return { ...s, theirs, market, lists: () => lists, end: () => { w.warp((market().maxStaleness as bigint) + 10n); w.send([startWindDown(w.programs.percolator, { market: x.market })]).must(); forget(); } };
}

describe.skipIf(!SDK)("somebody's place in a market, wherever it is in their account", () => {
  it("in the closed dex nobody opens an account of their own, so no place there is behind another market's", async () => {
    const { w, x, wallet, ctx, conn } = await scene(0), core = w.programs.percolator, dex = ctx.lean.deployment.dex; expect(closedDexOf(w.addons.riskController, core, ctx.lean.deployment.quoteMint).equals(dex)).toBe(true); expect(x.keys.dex.equals(dex)).toBe(true);
    const lamports = Number(w.svm.minimumBalanceForRentExemption(BigInt(PORTFOLIO_SIZE))), open = () => { const a = Keypair.generate(), r = w.send([SystemProgram.createAccount({ fromPubkey: wallet.publicKey, newAccountPubkey: a.publicKey, programId: core, space: PORTFOLIO_SIZE, lamports }), initPortfolio(core, { dex, portfolio: a.publicKey, owner: wallet.publicKey })], [wallet, a]) as { ok: boolean }; return r.ok && w.exists(a.publicKey); };
    expect(open()).toBe(false);
    // control: the same transaction, and byte 7 of the dex says "open": so it was refused for that and nothing else
    const d = (await conn.getAccountInfo(dex))!, b = Buffer.from(d.data); expect(b[7]).toBe(1); b[7] = 0; w.setData(dex, d.owner, b); expect(open()).toBe(true);
  }, 240_000);
  it("at place 0 one list is enough", async () => { const t = await scene(0), c = await readCrowd(t.ctx, t.x.keys); expect([c.whole, c.books.length]).toEqual([true, 3]); expect(t.lists()).toBe(1); }, 240_000);
  it.each([[1, "nothing"], [3, "another market"], [7, "nothing"]] as const)("at place %i behind %s: found, and the market's counts add up", async (place, front) => {
    const t = await scene(place, front), c = await readCrowd(t.ctx, t.x.keys); expect(c.books.some((b) => b.address.equals(t.theirs))).toBe(true); expect(c.whole).toBe(true);
  }, 240_000);
  it.each([[0], [1], [7]])("a market that has ended, theirs at place %i: the creator's liquidity comes out, and a winner's money", async (place) => {
    const t = await scene(place); t.end(); const creator = t.x.creator as Keypair, a = { cfgAddress: t.x.keys.cfg, wallet: creator.publicKey }, send = (by: Keypair) => (p: { instructions: unknown[]; signers: unknown[] }) => { const r = deliver(t.w, [by])(p.instructions as never, p.signers as never) as { ok: boolean }; forget(); return r.ok; };
    const base = { ctx: t.ctx, pool: t.x.keys, wallet: t.wallet.publicKey }, seat = PO.deriveSeat(t.x.keys.program, t.x.keys.cfg, t.wallet.publicKey)[0];
    const { st } = await settleFirst(t.ctx, a, send(creator) as never); expect(st.left).toBe(0);
    for (let i = 0; i < 4 && t.w.exists(seat); i++) { try { send(t.wallet)(await planLeave(base) as never); } catch { forget(); } t.w.warp(216_000n); }
    let left = 1n; for (let i = 0; i < 4 && left; i++) { forget(); const now = await readLiquidity(t.ctx, a); left = now.book!.capital + now.book!.lockedMm + now.book!.pendingPnl; if (left) try { send(creator)(await planLpWithdraw(t.ctx, { owner: creator.publicKey, st: now, amount: now.book!.capital }) as never); } catch { forget(); } t.w.warp(216_000n); }
    expect(left).toBe(0n);
  }, 240_000);
});
