// @vitest-environment node
/** The app once read only the first 450 seats of a pool, before it looked who has a position. A stranger's empty seats (rent only, no deposit) in front: does the app still get the creator's liquidity and a winner's gain out of a market that has ended? */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { PORTFOLIO_SIZE, companions, startWindDown } from "@percolator/lean";
import { planLpWithdraw, readLiquidity, lockLine } from "@/lib/engine/addons/views/lp-withdraw";
import { othersIn } from "./settle-first";
import { planLeave, planClear } from "@/lib/engine/addons/seat/plans";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();
const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
const say = (t: string) => process.stderr.write(`${t}\n`);
afterEach(() => { invalidateReads(); __clearProofsForTest(); vi.restoreAllMocks(); });
async function scene(empties: number, first: boolean, winner: boolean) {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, conn } = s, creator = x.creator as Keypair, core = w.programs.percolator, market = () => w.market(x.market); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  // the stranger's seats: nothing in them. On a chain their place in the node's list is by nobody's choice; here they are put in front (`first`), or behind
  const strangers = new Set<string>();
  for (let i = 0; i < empties; i++) { const wallet = Keypair.generate(), account = Keypair.generate(); w.fund(wallet.publicKey); w.send(PO.newSeatIxs(x.keys, { wallet: wallet.publicKey, portfolio: account.publicKey }), [wallet, account]).must(); strangers.add(PO.deriveSeat(x.keys.program, x.keys.cfg, wallet.publicKey)[0].toBase58()); }
  if (empties) { const real = (conn.getProgramAccounts as (...a: unknown[]) => Promise<{ pubkey: { toBase58(): string } }[]>).bind(conn); (conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async (...a: unknown[]) => { const r = await real(...a); return [...r].sort((p, q) => (Number(strangers.has(q.pubkey.toBase58())) - Number(strangers.has(p.pubkey.toBase58()))) * (first ? 1 : -1)); }; }
  const absent = Keypair.generate(); w.fund(absent.publicKey); const theirs = await sitDown({ ...s, wallet: absent }, 1_000n * U, 10n * U); if (winner) await sitDown(s, 1_000n * U, 9n * U, false);
  const goal = 80n * U; for (let i = 0; i < 300 && market().markPrice !== goal; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = cur - step < goal ? goal : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; }
  w.warp((market().maxStaleness as bigint) + 10n); w.send([startWindDown(core, { market: x.market })]).must(); invalidateReads();
  const go = async (plan: Promise<EnginePlan> | EnginePlan, by: Keypair) => { try { const p = await plan; refuseEnd(p); const r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); return r.ok ? "sent" : `REFUSED ${r.code}`; } catch (e) { return (e as Error).message; } };
  say(`empties ${empties} first ${first}: seen by othersIn ${(await othersIn(ctx, x.keys, x.keys.lpPortfolio)).length}; rent of one seat ${Number(w.svm.minimumBalanceForRentExemption(BigInt(PO.SEAT_SIZE)) + w.svm.minimumBalanceForRentExemption(BigInt(PORTFOLIO_SIZE))) / 1e9} SOL`);
  return { ...s, creator, market, go, theirs, absent };
}
const lpOut = async (t: Awaited<ReturnType<typeof scene>>) => {
  const owner = t.creator.publicKey; let left = 0n, res = "";
  for (let i = 0; i < 4; i++) { invalidateReads(); const st = await readLiquidity(t.ctx, { cfgAddress: t.x.keys.cfg, wallet: owner }), all = st.book!.capital;
    let part = all; for (let k = 0; k < 12; k++) { res = await t.go(planLpWithdraw(t.ctx, { owner, st, amount: part }), t.creator); if (res === "sent") break; part = (part * 9n) / 10n; }
    invalidateReads(); const now = await readLiquidity(t.ctx, { cfgAddress: t.x.keys.cfg, wallet: owner }); left = now.book!.capital + now.book!.lockedMm + now.book!.pendingPnl;
    say(`press ${i}: balance ${all} pending ${st.book!.pendingPnl} settles ${st.settles} left ${st.left} steps ${st.steps.length} -> asked ${part}: ${res}; still in: capital ${now.book!.capital} locked ${now.book!.lockedMm} pending ${now.book!.pendingPnl}; status ${t.market().status} active legs ${t.market().activeLegs} "${lockLine(st)}"`); if (left === 0n) break; t.w.warp(216_000n); }
  return left;
};
describe.skipIf(!SDK)("a market that ended, one trader who stays away, and a stranger's empty seats", () => {
  it("CONTROL: no empty seats: all of the liquidity and its gain", async () => { expect(await lpOut(await scene(0, true, false))).toBe(0n); }, 240_000);
  it("CONTROL: 450 empty seats behind the trader's", async () => { expect(await lpOut(await scene(450, false, false))).toBe(0n); }, 400_000);
  it("SCENE: 450 empty seats in front", async () => { expect(await lpOut(await scene(450, true, false))).toBe(0n); }, 400_000);
  it.each([[0], [450]])("a winner beside it, %i empty seats in front: the gain comes", async (n) => {
    const t = await scene(n, true, true), base = { ctx: t.ctx, pool: t.x.keys, wallet: t.wallet.publicKey }; say(`clear: ${await t.go(planClear(base), t.wallet)}`); let got = 0n;
    for (let i = 0; i < 6 && t.w.exists(PO.deriveSeat(t.x.keys.program, t.x.keys.cfg, t.wallet.publicKey)[0]); i++) { try { invalidateReads(); const p = await planLeave(base); const r = await t.go(p, t.wallet); if (r === "sent") got += p.amount; say(`withdraw ${i}: ${p.amount} more ${p.more} claims ${p.claims} ${r}`); } catch (e) { say(`withdraw ${i}: ${(e as Error).message}`); } t.w.warp(216_000n); }
    say(`winner got ${got}`); expect(t.w.exists(PO.deriveSeat(t.x.keys.program, t.x.keys.cfg, t.wallet.publicKey)[0])).toBe(false);
  }, 400_000);
});
