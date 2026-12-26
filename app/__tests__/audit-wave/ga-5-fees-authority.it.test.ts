// @vitest-environment node
/** council r2 risk: a creator's fees in every state of the market, fees put into the liquidity after the price stopped, an LP authority that is not the creator, two equal and opposite absent traders, the sentence about a cut gain */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { STATUS, companions, resolveMarket, startWindDown } from "@percolator/lean";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { addFeesProblem, planAddFees } from "@/lib/engine/addons/launcher/reinvest";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { lockLine, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { readPools } from "@/lib/engine/addons/my-money";
import { planEndMarket, planLeave, planClear } from "@/lib/engine/addons/seat/plans";
import { leftText } from "@/lib/engine/addons/seat/words";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
const { riskController: RC } = companions, PRICE = 100n * U;
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };

async function world(pool?: bigint) {
  const s = await realWorld("user", PRICE, pool), { w, x, desk, ctx } = s, core = w.programs.percolator, creator = x.creator as Keypair;
  Object.assign(s.conn, { getTokenAccountBalance: async (k: PublicKey) => { try { return { value: { amount: `${w.tokens(k)}` } }; } catch { throw new Error("could not find account"); } } });
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market);
  const to = (target: bigint) => { for (let i = 0; i < 1500 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; } };
  const go = async (plan: EnginePlan | Promise<EnginePlan>, by: Keypair) => { const p = await plan; refuseEnd(p); const r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); return r.ok ? "sent" : `refused ${r.code}`; };
  const other = async (money: bigint, qty: bigint, buys = true) => { const wallet = Keypair.generate(); w.fund(wallet.publicKey); return { wallet, account: await sitDown({ ...s, wallet }, money, qty, buys) }; };
  const usdc = (k: PublicKey) => { try { return w.tokens(getAssociatedTokenAddressSync(w.mint.publicKey, k)) as bigint; } catch { return 0n; } };
  const read = async (wallet = creator.publicKey) => { invalidateReads(); return readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet }); };
  const out = async (by = creator) => { const st = await read(by.publicKey); return `${st.book!.capital}: ${await go(planLpWithdraw(ctx, { owner: by.publicKey, st, amount: st.book!.capital }), by)}`; };
  return { ...s, core, creator, market, to, go, other, usdc, read, out };
}
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("a creator's fees", () => {
  for (const state of ["trading", "price gone", "ending", "settled"]) it(`claim, ${state}: what is shown is what is paid`, async () => {
    const t = await world(), a = await t.other(2_000n * U, 20n * U); if (state !== "trading") t.w.warp(217_000n);
    if (state === "ending" || state === "settled") t.w.send([startWindDown(t.core, { market: t.x.market })]).must();
    if (state === "settled") { await t.go(planClear({ ctx: t.ctx, pool: t.x.keys, wallet: a.wallet.publicKey }), a.wallet); await t.out(); t.w.send([resolveMarket(t.core, { market: t.x.market })]); }
    invalidateReads(); const e = (await readEarnings(t.ctx, [t.x.record])).get(t.x.market.toBase58())!, had = t.usdc(t.creator.publicKey), r = await t.go(planClaim(t.ctx, { record: t.x.record, payer: t.creator.publicKey }), t.creator), got = t.usdc(t.creator.publicKey) - had;
    say(`fees, ${state} (status ${t.market().status}): shown ${e.claimable}, ${r}, paid ${got}`); expect(e.claimable).toBeGreaterThan(0n); expect(got).toBe(e.claimable);
  }, 120_000);

  it("into the liquidity when the price has stopped and somebody is in: is it offered, and does it come back?", async () => {
    const t = await world(), me = t.creator.publicKey; await t.other(2_000n * U, 20n * U); t.w.warp(100_000n); invalidateReads();
    const ata = getAssociatedTokenAddressSync(t.w.mint.publicKey, me), src = t.w.tokenAccount(me, 500n * U); t.w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, t.w.mint.publicKey), createTransferInstruction(src, ata, me, 500n * U)], [t.creator]).must();
    const st = await readEnableChain(t.ctx, t.x.market, me), e = (await readEarnings(t.ctx, [t.x.record])).get(t.x.market.toBase58())!, problem = addFeesProblem(st, me, e.claimable, 400n * U), before = await t.read();
    const { plan } = await planAddFees({ ctx: t.ctx }, me, { market: t.x.market, record: t.x.record, amount: 400n * U }, st, e.claimable), r = await t.go(plan, t.creator), after = await t.read();
    say(`price ${100_000n} slots old: the page's reason against it: ${problem}; ${r}; balance ${before.book!.capital} -> ${after.book!.capital}, locked ${after.locked}, end in ${after.end}; out now: ${await t.out()}`);
    t.w.warp(130_000n); const now = await t.read(); say(`a day: end ${now.end} ${await t.go(planEndMarket(t.ctx, { market: now.market, dex: now.cfg.dex, wallet: me }), t.creator)}; out: ${await t.out()}`); expect((await t.read()).book!.capital).toBe(0n);
  }, 120_000);
});

describe.skipIf(!SDK)("the liquidity of a wallet that is not the creator", () => {
  it("found, ended, paid to that wallet; the creator is refused", async () => {
    const t = await world(), boss = Keypair.generate(); t.w.fund(boss.publicKey); await t.other(2_000n * U, 20n * U);
    const d = Buffer.from(t.w.data(t.x.keys.cfg)); boss.publicKey.toBuffer().copy(d, 168); t.w.setData(t.x.keys.cfg, t.x.keys.program, d); invalidateReads(); t.w.warp(217_000n);
    const mine = await readPools(t.ctx, boss.publicKey), theirs = await readPools(t.ctx, t.creator.publicKey); say(`found for the authority ${mine.length} (${mine[0]?.capital}), for the creator ${theirs.length}`);
    const s = await t.read(boss.publicKey); expect(s.end).toBe(0n); expect(await t.go(planEndMarket(t.ctx, { market: s.market, dex: s.cfg.dex, wallet: boss.publicKey }), boss)).toBe("sent");
    say(`the creator: ${await t.out(t.creator)}`); const all = (await t.read(boss.publicKey)).book!.capital, r = await t.out(boss); say(`the authority: ${r}, received ${t.usdc(boss.publicKey)}`); expect(t.usdc(boss.publicKey)).toBe(all);
  }, 120_000);
});

describe.skipIf(!SDK)("two absent traders, equal and opposite, so that the pool holds nothing", () => {
  for (const same of [true, false]) it(same ? "equal" : "CONTROL: one a little larger", async () => {
    const t = await world(); await t.other(4_000n * U, 40n * U); await t.other(4_000n * U, same ? 40n * U : 39n * U, false); t.w.warp(217_000n);
    const s0 = await t.read(); say(`end ${s0.end}`); expect(await t.go(planEndMarket(t.ctx, { market: s0.market, dex: s0.cfg.dex, wallet: t.creator.publicKey }), t.creator)).toBe("sent");
    const s = await t.read(), r = await t.out(); let got = 0n; const all = s.book!.capital;
    if (!r.endsWith("sent")) for (let part = all / 2n; part >= U; part /= 2n) for (;;) { const st = await t.read(); if ((await t.go(planLpWithdraw(t.ctx, { owner: t.creator.publicKey, st, amount: part }), t.creator)) !== "sent") break; got += part; }
    const kept = (await t.read()).book!.capital; say(`${same ? "equal" : "not equal"}: page "${lockLine(s)}", steps for others ${s.ends.others?.length ?? 0}, positions ${t.market().activeLegs}; all ${r}; by ever smaller presses ${got}; KEPT IN ${kept}`); expect(kept).toBe(0n);
  }, 120_000);
});

describe.skipIf(!SDK)("a gain that is paid in part", () => {
  it("the amount in the sentence is what is missing", async () => {
    const t = await world(), me = { ctx: t.ctx, pool: t.x.keys, wallet: t.wallet.publicKey }; await sitDown(t, 2_000n * U, 12n * U, false);
    for (let i = 0; i < 6; i++) await t.other(i % 2 ? 80n * U : 400n * U, 2n * U); t.to(55n * U); t.w.warp(4_600n); t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); invalidateReads();
    const start = 2_000n * U + 12n * 45n * U; say("clear", await t.go(planClear(me), t.wallet)); let cut = 0n;
    for (let i = 0; i < 8; i++) { const p = await planLeave(me).catch((e: Error) => e); if (p instanceof Error) { say(p.message); break; } const r = await t.go(p, t.wallet); say(`amount ${p.amount} cut ${p.cut} more ${p.more} claims ${p.claims} closes ${p.closes}: ${r} "${leftText(p)}"`); if (p.cut) cut = p.cut; if (r !== "sent" || p.closes) break; t.w.warp(200n); }
    const got = t.usdc(t.wallet.publicKey); say(`won and put in ${start} (before the fee and the spread), got ${got}, missing ${start - got}, said ${cut}, status ${t.market().status} (${STATUS.RESOLVED})`); expect(start - got - cut).toBeLessThan(20n * U); expect(cut).toBeGreaterThan(0n);
  }, 120_000);
});
