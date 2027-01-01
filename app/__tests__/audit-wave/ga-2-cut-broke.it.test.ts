// @vitest-environment node
/** (records, 2) A position that Core cut to nothing whose owner owes more than they have, and then no price any more. One trader goes broke and Core cuts the other side to nothing: N winners who stay away leave N finished records. Does the creator's withdrawal, which clears them, fit a transaction and pay? */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputeBudgetProgram, Keypair, Transaction } from "@solana/web3.js";
import { clearDeadLeg, companions, liquidatePortfolio, simulateRefresh, startWindDown } from "@percolator/lean";
import { planBufferAdd } from "@/lib/engine/addons/buffer";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { planLpWithdraw, readLiquidity, lockLine } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();
const { riskController: RC } = companions, PRICE = 100n * U;
const say = (t: string) => process.stderr.write(`${t}\n`);
afterEach(() => { invalidateReads(); __clearProofsForTest(); vi.restoreAllMocks(); });
const HASH = Keypair.generate().publicKey.toBase58();
const wire = (p: EnginePlan, payer: Keypair): number => {
  const t = new Transaction({ feePayer: payer.publicKey, recentBlockhash: HASH }).add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...p.instructions);
  const m = t.compileMessage(); let n = 1 + 64 * m.header.numRequiredSignatures + 3 + 1 + 32 * m.accountKeys.length + 32 + 1;
  for (const i of t.instructions) n += 1 + 1 + i.keys.length + 1 + (i.data.length > 127 ? 1 : 0) + i.data.length; return n;
};
async function scene(second: "broke" | "solvent", units = 10n, cleared = false) {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx } = s, creator = x.creator as Keypair, core = w.programs.percolator, market = () => w.market(x.market); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  const rc = () => w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); rc(); }
  const { mint } = await ctx.lean.client.vaultAccounts(), owner = creator.publicKey, ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 2_000n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 2_000n * U)], [creator]).must();
  const add = await planBufferAdd(ctx, { market: x.market, owner, amount: 2_000n * U }); if (!deliver(w, [creator])(add.instructions, add.signers).ok) throw new Error("buffer");
  const to = (target: bigint) => { for (let i = 0; i < 600 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; } };
  const long = await sitDown(s, 550n * U, 10n * U); to(20n * U); for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, 20n * U); w.crank(x); rc(); }
  const other = Keypair.generate(); w.fund(other.publicKey); const short = await sitDown({ ...s, wallet: other }, second === "broke" ? (125n * U * units) / 10n : 500n * U, units * U, false); to(36n * U);
  const q = w.send([liquidatePortfolio(core, { dex: x.keys.dex, portfolio: long, markets: [x.market] })]); const r = simulateRefresh(w.portfolio(short), new Map([[x.market.toBase58(), market()]]), w.slot);
  say(`${second}: op 12 on the long ${q.ok} ${q.code ?? ""}; status ${market().status}; oi ${market().oiLong}/${market().oiShort}; the short's refresh ${r.ok ? "ok" : (r as { code: number }).code}, raw ${w.portfolio(short).legs[0]?.rawBasis}, capital ${w.portfolio(short).capital}; lp legs ${w.portfolio(x.keys.lpPortfolio).legs.map((l: { rawBasis: bigint }) => l.rawBasis).join()}`);
  if (cleared) say(`a stranger clears the pool's own dead position (ops 5 and 13, anybody may): ${w.send([companions.poolOrders.fresh(x.keys, x.keys.lpPortfolio), clearDeadLeg(core, { market: x.market, portfolio: x.keys.lpPortfolio })]).ok}`);
  const at = { cfgAddress: x.keys.cfg, wallet: owner };
  const press = async (when: string) => { invalidateReads(); const st = await readLiquidity(ctx, at), p = await planLpWithdraw(ctx, { owner, st, amount: st.book!.capital }); refuseEnd(p); const z = deliver(w, [creator])(p.instructions, p.signers) as { ok: boolean; code: unknown }; say(`${when}: locked ${st.locked} end ${st.end} positions ${st.book!.positions} settles ${st.settles} "${lockLine(st)}" balance ${st.book!.capital} -> ${z.ok ? "PAID" : `REFUSED ${z.code}`}`); return { ok: z.ok, end: st.end }; };
  return { ...s, press, market, core, creator, short };
}
describe.skipIf(!SDK)("the creator's liquidity behind a position cut to nothing, then no price", () => {
  it.each([["broke", 10n, false], ["solvent", 10n, false], ["broke", 5n, false], ["broke", 5n, true], ["broke", 1n, true]] as const)("the owner of it is %s, %s units short beside 10 long, the pool's dead position cleared by a stranger: %s", async (second, units, cleared) => {
    say(`--- ${second} ${units} cleared ${cleared}`); const t = await scene(second, units, cleared); let out = (await t.press("price young")).ok, end: bigint | undefined;
    for (let day = 0; day < 6 && !out; day += 2) { t.w.warp(day ? 432_000n : 9_500n); const r = await t.press(`day ${day}`); out = r.ok; end = r.end; }
    if (!out) { t.w.send([startWindDown(t.core, { market: t.x.market })]).must(); say(`control, after a stranger's op 14: ${(await t.press("ended")).ok}`); }
    expect(out || end === 0n).toBe(true);
  }, 240_000);
});
