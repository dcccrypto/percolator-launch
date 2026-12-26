// @vitest-environment node
/** (2: the end is offered) losers.ts othersIn reads the first 450 seats of a pool, before it looks who has a position. A stranger's empty seats (rent only, no deposit) in front: does the app still get the creator's liquidity and a winner's gain out of a market that has ended? */
import { afterEach, describe, expect, it, vi } from "vitest";
import nacl from "tweetnacl";
import { Keypair } from "@solana/web3.js";
import { PORTFOLIO_SIZE, companions, startWindDown } from "@percolator/lean";
import { planLpWithdraw, readLiquidity, lockLine } from "@/lib/engine/addons/views/lp-withdraw";
import { readLeft } from "@/lib/engine/addons/my-money";
import { othersIn } from "@/lib/engine/addons/seat/losers";
import { planLeave, planOf } from "@/lib/engine/addons/seat/plans";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
const say = (t: string) => process.stderr.write(`${t}\n`);
afterEach(() => { invalidateReads(); __clearProofsForTest(); vi.restoreAllMocks(); });
async function scene(empties: number, ended: boolean) {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, conn } = s, core = w.programs.percolator, market = () => w.market(x.market); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const absent = Keypair.generate(); w.fund(absent.publicKey); const theirs = await sitDown({ ...s, wallet: absent }, 1_000n * U, 10n * U), mine = await sitDown(s, 1_000n * U, 9n * U, false);
  const goal = 80n * U; for (let i = 0; i < 300 && market().markPrice !== goal; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = cur - step < goal ? goal : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; }
  // the winner closes, by a signed order at the servers' price
  const v = (await PO.readSeat(conn, x.keys, s.wallet.publicKey))!, o = { seat: v.address, seq: v.seq, qty: PO.ALL, worst: 160n * U, buys: true, reduceOnly: true, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, b = PO.orderMessage(o);
  const r = desk.fill({ order: b.toString("base64"), sig: Buffer.from(nacl.sign.detached(b, s.wallet.secretKey)).toString("base64"), key: s.wallet.publicKey.toBase58(), portfolio: mine.toBase58() }); say(`close: ${r.ok} ${r.code ?? ""}`);
  w.warp((market().maxStaleness as bigint) + 10n); if (ended) w.send([startWindDown(core, { market: x.market })]).must();
  // the stranger comes only now: the price is old already
  const strangers = new Set<string>(); let opened = 0;
  for (let i = 0; i < empties; i++) { const wallet = Keypair.generate(), account = Keypair.generate(); w.fund(wallet.publicKey); if (w.send(PO.newSeatIxs(x.keys, { wallet: wallet.publicKey, portfolio: account.publicKey }), [wallet, account]).ok) opened++; strangers.add(PO.deriveSeat(x.keys.program, x.keys.cfg, wallet.publicKey)[0].toBase58()); }
  if (empties) { const real = (conn.getProgramAccounts as (...a: unknown[]) => Promise<{ pubkey: { toBase58(): string } }[]>).bind(conn); (conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async (...a: unknown[]) => { const q = await real(...a); return [...q].sort((p, y) => Number(strangers.has(y.pubkey.toBase58())) - Number(strangers.has(p.pubkey.toBase58()))); }; }
  invalidateReads(); say(`empties asked ${empties}, opened ${opened} (market status ${market().status}); seen by othersIn ${(await othersIn(ctx, x.keys, mine)).length}`);
  const go = async (plan: Promise<EnginePlan> | EnginePlan, by: Keypair) => { try { const p = await plan; refuseEnd(p); const q = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); return q.ok ? "sent" : `REFUSED ${q.code}`; } catch (e) { return (e as Error).message; } };
  return { ...s, market, go, theirs, mine };
}
describe.skipIf(!SDK)("a price that is 30 minutes old, a winner without a position, a solvent loser who stays away, a market on no list", () => {
  it.each([[0], [450]])("%i empty seats of a stranger: is the end of the market offered, and does it go through?", async (n) => {
    const t = await scene(n, false), base = { ctx: t.ctx, pool: t.x.keys, wallet: t.wallet.publicKey }, row = (await readLeft(t.ctx, t.wallet.publicKey, new Set())).left[0]!;
    say(`n ${n}: offered ${row.steps.join()} wait ${row.wait}`); let got = 0n;
    if (n) { const end = await t.go(planOf.end(base), t.wallet); say(`press "End the market": ${end}; status ${t.market().status}; the absent trader's position ${t.w.portfolio(t.theirs).legs[0]?.rawBasis}, their capital ${t.w.portfolio(t.theirs).capital}`); }
    for (let i = 0; i < 4 && t.w.exists(t.mine); i++) { try { invalidateReads(); const p = await planLeave(base), r = await t.go(p, t.wallet); if (r === "sent") got += p.amount; say(`withdraw ${i}: ${p.amount} more ${p.more}: ${r}`); } catch (e) { say(`withdraw ${i}: ${(e as Error).message}`); } t.w.warp(1_000n); }
    say(`got ${got}; market status ${t.market().status}`); expect(row.steps).not.toContain("end"); expect(t.market().status).toBe(0);
  }, 400_000);
  it("the read of the others' accounts fails (RPC busy), everything else answers: is the end offered, and does the press go through?", async () => {
    const t = await scene(0, false), base = { ctx: t.ctx, pool: t.x.keys, wallet: t.wallet.publicKey }, c = t.conn as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>; let failed = 0;
    for (const k of ["getMultipleAccountsInfo", "getMultipleAccountsInfoAndContext"]) { const real = c[k]!.bind(t.conn); c[k] = async (...a: unknown[]) => { if ((a[0] as { equals(x: unknown): boolean }[]).some((x) => x.equals(t.theirs))) { failed++; throw new Error("429 Too Many Requests"); } return real(...a); }; }
    const row = (await readLeft(t.ctx, t.wallet.publicKey, new Set())).left[0]!; say(`n rpc: offered ${row.steps.join()} wait ${row.wait}; reads that failed ${failed}`);
    const end = await t.go(planOf.end(base), t.wallet); say(`press "End the market" (rpc): ${end}; status ${t.market().status}; reads that failed ${failed}`); expect(row.steps).not.toContain("end"); expect(t.market().status).toBe(0);
  }, 200_000);
  it("may a stranger open seats in a market that has ended already?", async () => { await scene(3, true); }, 200_000);
});
