// @vitest-environment node
/** fa-3 (final review A, 26 Dec): liquidity behind a record that nobody clears, and a loss buffer in a market that lost its price, ended, or is closed. Real programs, the app's own plans. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { STATUS, closeMarket, companions, liquidatePortfolio, resolveMarket, startWindDown } from "@percolator/lean";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { lockLine, planSettleOthers, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { planClear, planLeave } from "@/lib/engine/addons/seat/plans";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const { riskController: RC } = companions, PRICE = 100n * U, DAY = 216_000n;
const say = (t: string) => process.stderr.write(`${t}\n`);

async function world(buffer: bigint) {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, wallet } = s, core = w.programs.percolator, creator = x.creator as Keypair; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market);
  const go = async (plan: Promise<EnginePlan>, by: Keypair) => { const p = await plan; refuseEnd(p); const r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); return r.ok ? "sent" : `REFUSED ${r.code}`; };
  // the creator puts money into the loss buffer, by the app's own plan
  const { mint } = await ctx.lean.client.vaultAccounts(), owner = creator.publicKey, ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, buffer);
  w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, buffer)], [creator]).must();
  expect(await go(planBufferAdd(ctx, { market: x.market, owner, amount: buffer }), creator)).toBe("sent");
  const to = (target: bigint) => { for (let i = 0; i < 300 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; } };
  const lp = async () => { invalidateReads(); const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: owner }); return { r: await go(planLpWithdraw(ctx, { owner, st, amount: st.book!.capital }), creator), records: st.recordsOpen, line: lockLine(st), all: st.book!.capital }; };
  const buf = async () => { invalidateReads(); return (await readBuffers(ctx, owner))[0]; };
  /** ask, wait, take, as the panel offers it */
  const bufferOut = async () => {
    const s0 = await buf(); if (!s0) return "no buffer is shown"; const log = [`worth ${s0.worth} ${bufferState(s0).at}`], at = { receipt: s0.address, owner };
    log.push(`ask: ${await go(planBufferAsk(ctx, at), creator).catch((e: Error) => e.message)}`); w.warp(s0.pool.withdrawDelaySlots + s0.pool.cooldownSlots + 5n);
    const s1 = await buf(), st = s1 ? bufferState(s1) : null; log.push(st ? `${st.at}${st.at === "ready" ? ` pays ${st.pays}` : ""}` : "gone");
    log.push(`take: ${await go(planBufferTake(ctx, at), creator).catch((e: Error) => e.message)}`); return log.join(" | ");
  };
  return { ...s, core, creator, market, go, to, lp, buf, bufferOut, base: { ctx, pool: x.keys, wallet: wallet.publicKey } };
}
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("the creator's liquidity after the only trader went broke and was closed by Core, in a market that trades on", () => {
  const scene = async (sync: boolean) => {
    const t = await world(2_000n * U), acc = await sitDown(t, 550n * U, 10n * U); t.to(40n * U);
    const r = t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: acc, markets: [t.x.market] })]);
    say(`op 12: ${r.ok} ${r.code ?? ""}; status ${t.market().status}; the trader's legs ${t.w.portfolio(acc).legs.length}; open interest ${t.market().oiLong}/${t.market().oiShort}`);
    if (sync) say(`syncRec: ${t.w.send([(await import(/* @vite-ignore */ `${SDK}/src/companions/risk.ts`)).syncRec(t.w.addons.riskController, { cfg: t.x.keys.cfg, takerPortfolio: acc, market: t.x.market })]).ok}`);
    const a = await t.lp(); say(`at once: ${a.r}, records ${a.records}, "${a.line}"`); if (a.r === "sent") return a.r;
    for (let i = 0; i < 40; i++) { t.w.warp(200n); t.w.post(t.x, t.market().markPrice); t.w.crank(t.x); }
    t.w.warp(2n * DAY); const b = await t.lp(); say(`two days later: ${b.r}, records ${b.records}, "${b.line}"`); return b.r;
  };
  it("SCENE: nobody clears the record", async () => { expect(await scene(false)).toBe("sent"); }, 240_000);
  it("CONTROL: somebody clears it (syncRec, which the app never sends)", async () => { expect(await scene(true)).toBe("sent"); }, 240_000);
});

describe.skipIf(!SDK)("more than one press can carry, and the bytes", () => {
  it("our own builder of the step is the program's (the SDK keeps its own to itself)", async () => {
    const { syncRec } = await import("@/lib/engine/addons/held"), its = await import(/* @vite-ignore */ `${SDK}/src/companions/risk.ts`), k = () => Keypair.generate().publicKey, program = k(), cfg = k(), market = k(), of = k();
    expect(JSON.stringify(syncRec({ program, cfg, market }, of))).toBe(JSON.stringify(its.syncRec(program, { cfg, takerPortfolio: of, market })));
  });
  it("seven traders who all went broke: the page says how many, one press takes them off the books, and then the withdrawal is free", async () => {
    const t = await world(2_000n * U), me = { cfgAddress: t.x.keys.cfg, wallet: t.creator.publicKey }, accs = [];
    for (let i = 0; i < 7; i++) { const wallet = i ? Keypair.generate() : t.wallet; if (i) t.w.fund(wallet.publicKey); accs.push(await sitDown({ ...t, wallet }, 50n * U, U)); }
    await expect(planSettleOthers(t.ctx, me)).rejects.toThrow(/Nothing is left to settle/); // they have positions: nothing of theirs is touched
    expect(await readLiquidity(t.ctx, me)).toMatchObject({ locked: true, by: "holder", settles: 0, left: 0 });
    t.to(40n * U); for (const portfolio of accs) t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio, markets: [t.x.market] })]).must(); invalidateReads();
    const st = await readLiquidity(t.ctx, me); expect(st).toMatchObject({ locked: true, by: null, left: 2 }); expect(st).not.toHaveProperty("end"); expect(lockLine(st)).toMatch(/but 7 finished ones/);
    expect(await t.go(planSettleOthers(t.ctx, me), t.creator)).toBe("sent"); const now = await readLiquidity(t.ctx, me); expect(now).toMatchObject({ locked: false });
    expect((await t.lp()).r).toBe("sent"); invalidateReads(); expect((await readLiquidity(t.ctx, me)).recordsOpen).toBe(0n);
  }, 240_000);
  it("the other side of a broke trader was cut down to nothing (Core takes it from the winners): that is no position either, and the money of the one it belonged to stays theirs", async () => {
    const t = await world(2_000n * U), other = Keypair.generate(); t.w.fund(other.publicKey); const broke = await sitDown(t, 550n * U, 10n * U), theirs = await sitDown({ ...t, wallet: other }, 2_000n * U, U, false); t.to(40n * U); t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: broke, markets: [t.x.market] })]).must();
    invalidateReads(); expect(t.w.portfolio(theirs).legs[0]!.rawBasis).toBeGreaterThan(0n); expect(t.market().oiShort).toBe(0n); const st = await readLiquidity(t.ctx, { cfgAddress: t.x.keys.cfg, wallet: t.creator.publicKey }); expect(st.recordsOpen).toBeGreaterThan(0n); expect(st.locked).toBe(false);
    expect((await t.lp()).r).toBe("sent"); const base = { ctx: t.ctx, pool: t.x.keys, wallet: other.publicKey }; const out = await planLeave(base); expect(out.amount).toBeGreaterThan(1_990n * U); expect(await t.go(Promise.resolve(out), other)).toBe("sent"); expect(t.w.exists(theirs)).toBe(false);
  }, 240_000);
  it("one of them is still in: nothing is cleared for the others, the liquidity stays, and it says that somebody has a position", async () => {
    const t = await world(2_000n * U), other = Keypair.generate(); t.w.fund(other.publicKey); const broke = await sitDown(t, 550n * U, 10n * U); await sitDown({ ...t, wallet: other }, 2_000n * U, U); t.to(40n * U); t.w.send([liquidatePortfolio(t.core, { dex: t.x.keys.dex, portfolio: broke, markets: [t.x.market] })]).must();
    const r = await t.lp(); expect(r.r).toMatch(/1036/); expect(r.line).not.toMatch(/Nobody has a position/);
  }, 240_000);
});

describe.skipIf(!SDK)("the loss buffer in every state of its market", () => {
  it("the price is gone, somebody still has a position", async () => { const t = await world(500n * U); await sitDown(t, 100n * U, U / 2n); t.w.warp(3n * DAY); const r = await t.bufferOut(); say(`dead: ${r}`); expect(r).toMatch(/take: sent$/); }, 240_000);
  it("the market is ending, somebody still has a position", async () => { const t = await world(500n * U); await sitDown(t, 100n * U, U / 2n); t.w.warp(DAY); t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); const r = await t.bufferOut(); say(`ending: ${r}`); expect(r).toMatch(/take: sent$/); }, 240_000);
  it("settled, and somebody tries to close the market's account before the buffer is out", async () => {
    const t = await world(500n * U); await sitDown(t, 100n * U, U / 2n); t.w.warp(DAY); t.w.send([startWindDown(t.core, { market: t.x.market })]).must();
    say(`clear ${await t.go(planClear(t.base), t.wallet)}, leave ${await t.go(planLeave(t.base), t.wallet)}, liquidity ${(await t.lp()).r}, resolve ${t.w.send([resolveMarket(t.core, { market: t.x.market })]).ok}, status ${t.market().status} (${STATUS.RESOLVED})`);
    const c = t.w.send([closeMarket(t.core, { market: t.x.market, rentTo: t.creator.publicKey })]); say(`close the account: ${c.ok} ${c.code ?? ""}`);
    const r = await t.bufferOut(); say(`settled: ${r}`); expect(r).toMatch(/take: sent$/);
  }, 240_000);
});
