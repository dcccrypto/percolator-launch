// @vitest-environment node
/** Pack A, round 5, 1 and 3 (27 Dec), on the real programs. A person without a position whose gain the market still owes: strangers settle others, prices move and those settled in front of the withdrawal close
 *  while the wallet's window is open. Each press brings the person's own money, with two windows at most; the gain may come with a later one. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, simulateRefresh, startWindDown, type Portfolio } from "@percolator/lean";
import nacl from "tweetnacl";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { sendLeave } from "@/lib/engine/addons/seat/send-leave";
import { runPlan } from "@/lib/engine/addons/context";
import { GAIN_WAITS, KEPT_GAIN, OUT_ALREADY, leftText, whyNot } from "@/lib/engine/addons/seat/words";
import { markRefusedAfterSigning } from "@/lib/error-text";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U;
/* eslint-disable @typescript-eslint/no-explicit-any */
async function scene(n: number, fall: bigint) {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, wallet } = s, me = wallet.publicKey; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest();
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market), to = (target: bigint) => { for (let i = 0; i < 300 && market().markPrice !== target; i++) { const c = market().markPrice as bigint, d = (c * 80n) / 10_000n || 1n, nx = c - d < target ? target : c - d; w.warp(30n); w.post(x, nx); w.crank(x); desk.price = nx; } };
  const others: { who: Keypair; acc: any }[] = []; for (let i = 0; i < n; i++) { const who = Keypair.generate(); w.fund(who.publicKey); others.push({ who, acc: await sitDown({ ...s, wallet: who }, 300n * U, 2n * U) }); }
  const mine = await sitDown(s, 550n * U, 2n * U * BigInt(n), false); to(fall);
  const close = async (who: Keypair, acc: any, buys: boolean) => { const v = (await PO.readSeat(s.conn, x.keys, who.publicKey))!, o = { seat: v.address, seq: v.seq, qty: PO.ALL, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly: true, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, b = PO.orderMessage(o); const r = desk.fill({ order: b.toString("base64"), sig: Buffer.from(nacl.sign.detached(b, who.secretKey)).toString("base64"), key: who.publicKey.toBase58(), portfolio: acc.toBase58() }) as any; invalidateReads(); return r; };
  const r = await close(wallet, mine, true); expect(r.ok).toBe(true); w.warp(5n); w.post(x, desk.price); w.crank(x); invalidateReads();
  const dex = await ctx.lean.client.getDex(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me); w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint)], [wallet]).must();
  const p = w.portfolio(mine) as Portfolio; expect(p.legs.some((l) => l.posPnl > 0n) || p.capital > 0n).toBe(true);
  const press = async (inWindow: () => Promise<unknown>, /** what the chain says to the n-th one instead of taking it */ refuse: (n: number) => Error | null = () => null) => { const codes: unknown[] = [], sizes: number[] = []; const sender = async ({ plan }: any) => { sizes.push(plan.instructions.length); await inWindow(); const no = refuse(sizes.length); if (no) { codes.push("no"); throw no; } const r = deliver(w, [wallet])(plan.instructions, plan.signers) as any; invalidateReads(); codes.push(r.ok ? "ok" : r.code); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; };
    const was = w.tokens(ata) as bigint; let said = "", plan: any; try { plan = await sendLeave({ ctx, pool: x.keys, wallet: me, held: 0n }, async (pl) => { let q: any; await runPlan({ ctx, wallet: { publicKey: me } as never, sender, sleep: async () => {} } as never, "x", async () => (q = await pl())); return q; }); } catch (e) { said = whyNot(e); }
    return { codes, sizes, got: (w.tokens(ata) as bigint) - was, said, closes: plan?.closes, kept: plan?.kept, text: plan ? leftText(plan) : "" }; };
  const tick = async (bps: bigint) => { const c = market().markPrice as bigint, nx = c + (c * bps) / 10_000n; w.warp(8n); w.post(x, nx); w.crank(x); desk.price = nx; invalidateReads(); return market().markPrice as bigint; };
  const fresh = (acc: any) => { const r = w.send([PO.fresh(x.keys, acc)]); invalidateReads(); return r.ok; };
  return { ...s, tick, fresh, market, to, others, close, press, mine, me, view: () => readSeatView(ctx, x.keys, me) };
}
afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });



/** a blind stranger: he does not know when the window is open. After every price update he refreshes (Core op 10, open to anybody) whichever account has a gain to take: Core pays it out of the money that is
 *  booked for all gains, and pays nobody while less is booked than is owed in all. "none": the same prices, he sends nothing. "both": like "fee payer", and an atom of his into the account in every window. "fee payer": he has no seat at all, he uses the honest loser and the pool. "pairs": also `pairs` hedged pairs of his own, each settled whole every 4th update */
const siege = async (mode: "none" | "fee payer" | "pairs" | "anti" | "both", seed: number, presses = 10, pairs = 1, size = 500_000n) => {
  const t = await scene(1, 80n * U); let x = seed * 7919; const rnd = (n: number) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return Math.floor((x / 4294967296) * n); };
  const ps: any[][] = []; if (mode !== "fee payer" && mode !== "both") for (let k = 0; k < pairs; k++) { const mk = async (buys: boolean) => { const who = Keypair.generate(); t.w.fund(who.publicKey); return sitDown({ ...t, wallet: who }, 60n * U, size, buys); }; ps.push([await mk(true), await mk(false)]); }
  const lp = t.x.keys.lpPortfolio, honest = [t.others[0]!.acc, lp], id = t.x.market.toBase58(), all = (p: Portfolio) => p.capital + p.totalLockedMm + p.legs.reduce((s, l) => s + l.posPnl, 0n);
  const pending = (acc: any): bigint => { const p = t.w.portfolio(acc) as Portfolio, r = simulateRefresh(p, new Map([[id, t.market()]]), t.w.slot); return r.ok ? all(r.portfolio) - all(p) : 0n; };
  for (const a of [...honest, ...ps.flat(), ...honest]) t.fresh(a);
  let T = 0, sent = 0, nothing = 0, wins = 0; const tick = async () => { T++; await t.tick(BigInt(1 + rnd(15)) * (rnd(2) ? 1n : -1n)); if (mode === "none") return; let n = 0;
    const go = (list: any[], whole: boolean) => { const l = list.map((a) => ({ a, g: pending(a) })).filter((y) => whole || y.g > 0n).sort((a, b) => (a.g < b.g ? -1 : 1)); for (const y of l) if (t.fresh(y.a)) n++; };
    ps.forEach((p, k) => go(p, mode === "anti" ? T % (pairs + 1) === k + 1 : T % pairs === k)); go(honest, mode === "anti" ? T % (pairs + 1) === 0 : (mode === "fee payer" || mode === "both") && T % 3 === 0); if (n) sent++; };
  for (let k = 0; k < 6; k++) await tick();
  const him = Keypair.generate(); t.w.fund(him.publicKey); const his = t.w.tokenAccount(him.publicKey, U), atom = async () => { const v = await t.view(); if (v) t.w.send(await t.ctx.lean.client.deposit({ portfolio: v.seat.portfolio, depositor: him.publicKey, sourceToken: his, amount: 1n }), [him]); invalidateReads(); };
  let got = 0n; const codes: unknown[] = []; let said = ""; for (let k = 0; k < presses; k++) { const r = await t.press(async () => { wins++; if (mode === "both") await atom(); const was = t.market().markPrice as bigint, n = 1 + rnd(3), pl = [...honest, ...ps.flat()].map((a) => Number(pending(a)) / 1e6); for (let j = 0; j < n; j++) await tick(); }); got = r.got; codes.push(r.codes.join("/")); if (r.said) said = r.said; if (r.got > 0n) break; nothing++; await tick(); }
  return { nothing, codes, got, said };
};
describe.skipIf(!SDK)("money without a position and a gain that is owed", () => {
  it.each([["none", 1], ["none", 2], ...Array.from({ length: 12 }, (_, i) => ["fee payer", i + 1] as const), ["anti", 1], ["anti", 2], ["anti", 3], ["anti", 4], ...Array.from({ length: 12 }, (_, i) => ["both", i + 1] as const)] as ["none" | "fee payer" | "anti" | "both", number][])("%s, dice %i: the first press brings the person's own money", async (mode, seed) => {
    const r = await siege(mode, seed); expect(r).toMatchObject({ nothing: 0, said: "" }); expect(r.codes).toHaveLength(1); expect(String(r.codes[0]).split("/").length).toBeLessThanOrEqual(mode === "both" ? 3 : 2); expect(r.got).toBeGreaterThan(500n * U);
  }, 200_000);
  it("those who are settled in front of it close meanwhile: two windows at most, and the gain comes with the next presses", async () => {
    const t = await scene(4, 80n * U); let i = 0, all = 0n; const first = await t.press(async () => { const o = t.others[i++]; if (o) await t.close(o.who, o.acc, false); });
    expect(first.codes.length).toBeLessThanOrEqual(2); expect(first.got).toBeGreaterThan(500n * U); expect(first.said).toBe(""); all += first.got;
    for (let k = 0; k < 4 && (await t.view()); k++) { const r = await t.press(async () => {}); expect(r.codes.at(-1)).toBe("ok"); all += r.got; } expect(all).toBeGreaterThan(560n * U);
  }, 120_000);
  it.each([false, true])("an atom of a stranger in every window (the market ended meanwhile: %s): the first press brings the own money AND the gain, or a later one does; none brings only his atoms", async (ended) => {
    const t = await scene(1, 80n * U), who = Keypair.generate(); t.w.fund(who.publicKey); const his = t.w.tokenAccount(who.publicKey, U); let all = 0n;
    const atom = async () => { const v = await t.view(); if (!v) return; t.w.send(await t.ctx.lean.client.deposit({ portfolio: v.seat.portfolio, depositor: who.publicKey, sourceToken: his, amount: 1n }), [who]); invalidateReads(); };
    if (ended) { t.w.warp((t.market().maxStaleness as bigint) + 250_000n); invalidateReads(); t.w.send([startWindDown(t.w.programs.percolator, { market: t.x.market })]); t.w.warp(300_000n); invalidateReads(); }
    const first = await t.press(atom); all += first.got; expect(first.codes.length).toBeLessThanOrEqual(3); expect(first.got).toBeGreaterThan(540n * U); let more = 0;
    for (; more < 3 && all < 587n * U; more++) { const r = await t.press(atom); all += r.got; expect(r.got).toBeGreaterThan(10n * U); } expect(all).toBeGreaterThan(587n * U); expect(more).toBeLessThanOrEqual(ended ? 2 : 0);
  }, 200_000);
});
/** The attack on this repair itself (27 Dec, 15:26Z): the second press, when nothing but the gain is left, and what has nothing to do with a gain */
describe.skipIf(!SDK)("what the chain refuses once or always, by what is in the withdrawal", () => {
  const no = (code: number) => new Error(`custom program error: 0x${code.toString(16)}`), calm = async () => {};
  /** the own money is out, the gain is owed, and the one who owes it has been settled: the market can pay */
  const second = async () => { const t = await scene(1, 80n * U), first = await t.press(calm, (n) => (n === 1 ? no(108) : null)); expect(first).toMatchObject({ codes: ["no", "ok"], kept: "gain", said: "" }); expect(first.text).toContain(KEPT_GAIN); expect(t.fresh(t.others[0]!.acc)).toBe(true); return t; };
  /** the gain has been paid into the account: only money is there */
  const flat = async () => { const t = await scene(1, 80n * U), owed = () => (t.w.portfolio(t.mine) as Portfolio).legs.some((l) => l.posPnl > 0n); for (let k = 0; k < 6 && owed(); k++) { t.fresh(t.others[0]!.acc); t.fresh(t.mine); } expect(owed()).toBe(false); return t; };
  it.each([108, 122, 106, 119])("the gain alone is left, refused once with %i: it comes with the same press, and the account closes where nobody put money into it", async (code) => {
    const t = await second(), r = await t.press(calm, (n) => (n === 1 ? no(code) : null)); expect(r.codes).toEqual(["no", "ok"]); expect(r.got).toBeGreaterThan(30n * U); expect(r.said).toBe("");
    expect(!!(await t.view())).toBe(code === 119); expect(r.text).not.toContain("changed meanwhile");
  }, 120_000);
  it.each([108, 122, 106])("the gain alone is left, refused always with %i: three windows at most, and a sentence that is so", async (code) => {
    const t = await second(), r = await t.press(calm, () => no(code)); expect(r.codes.length).toBeLessThanOrEqual(3); expect(r.got).toBe(0n); expect(r.said).toBe(GAIN_WAITS); expect(await t.view()).toBeTruthy();
  }, 120_000);
  const pay = async (t: Awaited<ReturnType<typeof second>>, amount: bigint) => { const v = (await t.view())!, dex = await t.ctx.lean.client.getDex(); t.w.send(await t.ctx.lean.client.deposit({ portfolio: v.seat.portfolio, depositor: t.me, sourceToken: getAssociatedTokenAddressSync(dex.quoteMint, t.me), amount }), [t.wallet]); invalidateReads(); };
  // council D of 27 Dec, 7: goal 1's exception, both sides of its line. The gain here is $40
  it.each([[100_000n, 0n], [5n * U, 5n * U]] as const)("%i atoms of own money beside a gain of $40 that is refused every time: %i come", async (own, comes) => {
    const t = await scene(1, 80n * U); await t.press(calm, (n) => (n === 1 ? no(108) : null)); await pay(t, own); const r = await t.press(calm, (n) => (n === 1 || !comes ? no(108) : null));
    expect(r.got).toBe(comes); expect(r.codes).toEqual(comes ? ["no", "ok"] : ["no", "no", "no"]); if (!comes) expect(r.said).toBe(GAIN_WAITS);
  }, 120_000);
  // council D, 4: 119, 108, 122 and then all of it. Nobody can spoil a fourth one: with the gain paid nothing is left that others can change
  it("a stranger's atom, the gain taken by others, then the gain paid in the window of the own money alone: four windows, and all of it is out", async () => {
    const t = await scene(1, 80n * U), who = Keypair.generate(); t.w.fund(who.publicKey); const his = t.w.tokenAccount(who.publicKey, U), owed = () => (t.w.portfolio(t.mine) as Portfolio).legs.length > 0; let n = 0;
    const r = await t.press(async () => { n++; const v = await t.view(); if (v) t.w.send(await t.ctx.lean.client.deposit({ portfolio: v.seat.portfolio, depositor: who.publicKey, sourceToken: his, amount: 1n }), [who]); if (n === 3) for (let k = 0; k < 6 && owed(); k++) { t.fresh(t.others[0]!.acc); t.fresh(t.x.keys.lpPortfolio); t.fresh(t.mine); } invalidateReads(); }, (i) => (i === 2 ? no(108) : null));
    expect(r.codes).toEqual([119, "no", 122, "ok"]); expect(r.got).toBeGreaterThan(580n * U); expect(r.said).toBe("");
  }, 120_000);
  it.each([106, 126])("no gain at all, a price that was too old for a moment (%i): the same goes out again, and the account closes", async (code) => {
    const t = await flat(), r = await t.press(calm, (n) => (n === 1 ? no(code) : null)); expect(r).toMatchObject({ codes: ["no", "ok"], closes: true, said: "" }); expect(r.kept).toBeUndefined(); expect(await t.view()).toBeNull();
  }, 120_000);
  it.each([106, 126])("no gain at all, and the price stays too old (%i): six windows as with every press, no second round", async (code) => {
    const t = await flat(), r = await t.press(calm, () => no(code)); expect(r.codes).toHaveLength(6); expect(r.said).not.toBe("");
  }, 120_000);
  it("another tab takes all of it out while the window is open: the press says that the money is out", async () => {
    const t = await flat(), all = async () => { for (const o of [{ stays: true }, {}]) { const p = await planLeave({ ctx: t.ctx, pool: t.x.keys, wallet: t.me, held: 0n, ...o }) as any; expect((deliver(t.w, [t.wallet])(p.instructions, p.signers) as any).ok).toBe(true); invalidateReads(); } };
    const r = await t.press(async () => { if (await t.view()) await all(); }); expect(r).toMatchObject({ said: OUT_ALREADY }); expect(r.codes).toHaveLength(1); expect(r.got).toBeGreaterThan(500n * U); expect(await t.view()).toBeNull();
  }, 120_000);
  it.each([108, 119, 122])("signed bytes that went out more than once and were refused then (%i): the wallet is not opened again", async (code) => {
    const t = await scene(1, 80n * U), r = await t.press(calm, () => markRefusedAfterSigning(no(code))); expect(r.codes).toEqual(["no"]); expect(r.got).toBe(0n); expect(r.said).not.toBe("");
  }, 120_000);
});
