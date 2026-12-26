// @vitest-environment node
/** council r2 risk: zz-risk-absent-crowd seen from the page after the markets moved to another dex, by the app's own withdrawPress and nothing below it. CONTROL: five absent traders of the same total size */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { exactUsdc, lockLine, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { poolsElsewhere } from "@/lib/engine/addons/my-money";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import { settleFirst } from "./settle-first";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, movedOn, realWorld, sitDown } from "../engine/addons/real-world";
const { riskController: RC } = companions, PRICE = 100n * U;
const say = (...a: unknown[]) => { process.stderr.write(a.map(String).join(" ") + "\n"); };
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("the creator's liquidity in the earlier dex, traders who stay away, price +10 % and then none", () => {
  for (const [n, qty] of [[9, 10n], [5, 18n]] as [number, bigint][]) it(`${n} absent with ${qty} each`, async () => {
    const s = await realWorld("user", PRICE), { w, x, desk } = s, creator = x.creator as Keypair, me = creator.publicKey, market = () => w.market(x.market);
    for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
    for (let i = 0; i < n; i++) { const wallet = Keypair.generate(); w.fund(wallet.publicKey); await sitDown({ ...s, wallet }, 2_000n * U, qty * U); }
    const top = 110n * U; for (let i = 0; i < 1500 && market().markPrice !== top; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n, next = cur + step > top ? top : cur + step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; }
    w.warp(217_000n); const now = movedOn(s.ctx), log: string[] = [];
    const go = async (plan: Promise<EnginePlan>) => { const p = await plan; refuseEnd(p); const r = deliver(w, [creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); return r.ok ? "PAID" : `refused ${r.code}`; };
    invalidateReads(); const found = await poolsElsewhere(now, me); log.push(`found in the earlier dex: ${found.length}`);
    const read = async () => { invalidateReads(); return readLiquidity(now, { cfgAddress: found[0]!.cfg, wallet: me }); };
    const s0 = await read(); expect(s0.end).toBe(0n); log.push(`end the market: ${await go(planEndMarket(now, { market: s0.market, dex: s0.cfg.dex, wallet: me }))}`);
    const press = async (amount: bigint) => { const st = await read(); return go(planLpWithdraw(now, { owner: me, st, amount })); };
    await settleFirst(now, { cfgAddress: found[0]!.cfg, wallet: me }, async (p) => (await go(Promise.resolve(p))) === "PAID");
    let st = await read(); log.push(`"${lockLine(st)}"`, `all ${exactUsdc(st.book!.capital)}: ${await press(st.book!.capital)}`);
    if ((await read()).book!.capital) { log.push(`$100: ${await press(100n * U)}`); for (const day of [1n, 30n]) { w.warp(day * 216_000n); st = await read(); log.push(`day ${day}: "${lockLine(st)}" steps for others ${st.ends.others?.length ?? 0}, positions ${market().activeLegs}; all ${exactUsdc(st.book!.capital)}: ${await press(st.book!.capital)}`); }
      for (let part = (await read()).book!.capital / 2n; part >= U; part /= 2n) while ((await press(part)) === "PAID"); }
    const kept = (await read()).book!.capital; say(`\nRESULT earlier dex, ${n} absent: KEPT IN ${exactUsdc(kept)}\n  ${log.join("\n  ")}`); expect(kept).toBe(0n);
  }, 240_000);
});
