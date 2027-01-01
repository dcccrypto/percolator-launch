// @vitest-environment node
/**
 * fa-1, fa-2 (final review A, 26 Dec): a market whose token price stopped for good: who has a step in the app that gets the money out? The creator had none while one trader stayed away, and
 * neither had somebody with an unpaid gain beside a bankrupt seat. Real programs, the app's own flows (withdrawPress; planOf through runPlan and sendPlan). */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }), sent: [] as number[][] }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: { data: Uint8Array }[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); net.sent.push(a.instructions.map((i) => i.data[0]!)); return "sig"; } }));
import { Keypair, Transaction, type PublicKey, type VersionedTransaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { STATUS, companions, liquidatePortfolio, startWindDown } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { readLeft } from "@/components/lean/addons/ClosedSeats";
import { planEndMarket, planOf } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { whyNot } from "@/lib/engine/addons/seat/words";
import { lockLine, readLiquidity, withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown, walletOf, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U, DAY = 216_000n;
const say = (t: string) => process.stderr.write(`${t}\n`);

async function world() {
  __clearProofsForTest(); __forgetEntriesForTest(); invalidateReads(); net.sent = [];
  const s = await realWorld("user", PRICE), { w, x, ctx, desk } = s; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market), creator = x.creator as Keypair;
  // a node checks no signature in a test run (sigVerify false); the kit's stand-in signs with the world's payer only, so here the creator signs for themselves. The refusal and its code are the programs' own
  const kit = ctx.conn.simulateTransaction.bind(ctx.conn) as unknown as (tx: VersionedTransaction, o?: unknown) => Promise<unknown>;
  (ctx.conn as unknown as { simulateTransaction: unknown }).simulateTransaction = async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
    if (!tx.message.staticAccountKeys[0]!.equals(creator.publicKey)) return kit(tx, o);
    const t = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...Transaction.populate(tx.message as never, []).instructions); t.sign(creator);
    const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never), ok = typeof r.postAccounts === "function";
    if (!ok) { const text = String(r.toString?.() ?? r), m = /InstructionError\((\d+), Custom\((\d+)\)\)/.exec(text); return { value: { err: m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : text.slice(0, 300), logs: [], accounts: null } }; }
    const after = r.postAccounts() as { address: string; data: Uint8Array }[];
    return { value: { err: null, logs: [], accounts: o?.accounts?.addresses.map((k) => { const a = after.find((y) => y.address === k); return a ? { data: [Buffer.from(a.data).toString("base64"), "base64"] } : null; }) ?? null } };
  };
  const to = (target: bigint) => { for (let i = 0; i < 300 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; } };
  /** the creator's press of "Withdraw" on My markets */
  const lp = async (part: (all: bigint) => bigint) => {
    invalidateReads(); net.send = deliver(w, [creator]);
    const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }), all = st.book!.capital;
    const r = await withdrawPress({ ctx, wallet: walletOf(creator.publicKey), sleep: async () => {} }, { cfgAddress: x.keys.cfg, amount: part(all) });
    return { all, kind: r.kind as string, text: "text" in r ? r.text : "", line: lockLine(st), end: st.end };
  };
  /** the creator's press of "End the market" on the same panel */
  const endIt = async () => { invalidateReads(); net.send = deliver(w, [creator]); try { await runPlan({ ctx, wallet: walletOf(creator.publicKey), sleep: async () => {} }, "x", () => planEndMarket(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey })); return "sent"; } catch (e) { return whyNot(e); } };
  const press = async (who: Keypair, step: Step) => { invalidateReads(); net.send = deliver(w, [who]); try { await runPlan({ ctx, wallet: walletOf(who.publicKey), sleep: async () => {} }, "x", () => planOf[step]({ ctx, pool: x.keys, wallet: who.publicKey })); return "sent"; } catch (e) { return whyNot(e); } };
  const list = async (who: PublicKey) => { invalidateReads(); return (await readLeft(ctx, who, new Set())).left[0]; };
  const page = async (who: PublicKey) => { invalidateReads(); return waysHere((await readSeatView(ctx, x.keys, who))!, { address: x.market, coreState: market() }, w.slot); };
  return { ...s, market, creator, to, lp, endIt, press, list, page };
}
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("creator's liquidity: the price stops for good, one small position of somebody who never comes back", () => {
  it("held back while the price can still come; after a day the panel offers to end the market, and everything comes out", async () => {
    const t = await world(), acc = await sitDown(t, 5n * U, U / 20n);
    say(`position $${Number((t.w.portfolio(acc).legs[0].rawBasis * PRICE) / U) / 1e6}`);
    const young = await t.lp((v) => v); expect([young.kind, young.end]).toEqual(["refused", undefined]); expect(await t.endIt()).toMatch(/can get a price again/);
    t.w.warp(10_500n); const dead = await t.lp((v) => v); expect(dead.kind).toBe("refused"); expect(dead.end).toBeGreaterThan(200_000n); expect(await t.endIt()).toMatch(/you can end the market in about/); expect(t.market().status).toBe(STATUS.ACTIVE); expect(net.sent).toEqual([]);
    t.w.warp(dead.end! - 1n); expect((await t.lp((v) => v)).end).toBe(1n); expect(await t.endIt()).toMatch(/you can end the market in about/); t.w.warp(1n);
    const now = await t.lp((v) => v); expect([now.kind, now.end]).toEqual(["refused", 0n]); expect(await t.endIt()).toBe("sent"); expect(net.sent).toEqual([[14]]); expect(t.market().status).toBe(STATUS.WINDDOWN);
    const all = await t.lp((v) => v); say(`paid ${all.all}`); expect(all.kind).toBe("sent"); expect(all.all).toBeGreaterThan(49_000n * U);
  }, 240_000);
  it("100 days later as well, and never when a price can be had again", async () => {
    const t = await world(); await sitDown(t, 5n * U, U / 20n); t.w.warp(100n * DAY); t.w.post(t.x, PRICE);
    expect(await t.endIt()).toMatch(/can get a price again/); expect(net.sent).toEqual([]); expect(t.market().status).toBe(STATUS.ACTIVE);
    t.w.warp(100n * DAY); expect(await t.endIt()).toBe("sent"); expect((await t.lp((v) => v)).kind).toBe("sent");
  }, 240_000);
  it("CONTROL 1: the same, nobody has a position: it comes out", async () => { const t = await world(); t.w.warp(10n * DAY); expect((await t.lp((v) => v)).kind).toBe("sent"); }, 240_000);
  it("CONTROL 2: the same, and the trader does come back and ends the market: it comes out", async () => {
    const t = await world(); await sitDown(t, 5n * U, U / 20n); t.w.warp(10n * DAY); expect(await t.press(t.wallet, "close")).toBe("sent"); t.w.warp(200n);
    expect((await t.page(t.wallet.publicKey)).steps).toContain("end"); expect(await t.press(t.wallet, "end")).toBe("sent"); t.w.warp(5n);
    expect((await t.lp((v) => v)).kind).toBe("sent");
  }, 240_000);
  it("CONTROL 3: once anybody has ended the market on the chain, the app's own withdrawal pays all", async () => {
    const t = await world(); await sitDown(t, 5n * U, U / 20n); t.w.warp(DAY / 24n); expect((await t.lp((v) => v)).kind).toBe("refused");
    t.w.send([startWindDown(t.w.programs.percolator, { market: t.x.market })]).must(); expect((await t.lp((v) => v)).kind).toBe("sent");
  }, 240_000);
});

describe.skipIf(!SDK)("a winner who closed, while somebody on the other side owes more than they have and the price stops", () => {
  const scene = async (keeper: boolean, ended = false) => {
    const t = await world(), rival = Keypair.generate(); t.w.fund(rival.publicKey);
    const theirs = await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U), mine = await sitDown(t, 550n * U, 9n * U, false); t.to(30n * U);
    // the winner closes with a signed order at the servers' price
    const nacl = (await import("tweetnacl")).default, v = (await PO.readSeat(t.conn, t.x.keys, t.wallet.publicKey))!;
    const o = { seat: v.address, seq: v.seq, qty: PO.ALL, worst: 60n * U, buys: true, reduceOnly: true, madeSlot: t.w.slot as bigint, lastSlot: (t.w.slot as bigint) + 40n }, bytes = PO.orderMessage(o);
    const r = t.desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, t.wallet.secretKey)).toString("base64"), key: t.wallet.publicKey.toBase58(), portfolio: mine.toBase58() }); say(`close: ${r.ok} ${r.code ?? ""}`);
    if (keeper) say(`keeper: ${t.w.send([liquidatePortfolio(t.w.programs.percolator, { dex: t.x.keys.dex, portfolio: theirs, markets: [t.x.market] })]).ok} status ${t.market().status}`);
    const owed = (p: { legs: { posPnl: bigint }[] }) => p.legs.map((l) => `${l.posPnl}`).join();
    let got = false;
    for (let i = 0; i < 12 && !got; i++) {
      t.w.warp(DAY + 10n);
      // may a keeper that comes late still help? And does ending the market, which the page does not offer to somebody without a position?
      if (i === 1 && !keeper && !ended) { const l = t.w.send([liquidatePortfolio(t.w.programs.percolator, { dex: t.x.keys.dex, portfolio: theirs, markets: [t.x.market] })]); say(`a late keeper's op 12: ${l.ok} ${l.code ?? ""}`); say(`the winner's own press of "end", which is not offered: ${await t.press(t.wallet, "end")}`); }
      if (i === 1 && ended) say(`ended by anybody: ${t.w.send([startWindDown(t.w.programs.percolator, { market: t.x.market })]).ok}`);
      const row = await t.list(t.wallet.publicKey); if (!row) { got = true; break; }
      const p = t.w.portfolio(mine), res = row.steps[0] ? await t.press(t.wallet, row.steps[0]) : "-";
      say(`day ${i + 1}: offered ${row.steps.join()} wait ${row.wait} worth ${row.worth} capital ${p.capital} owed ${owed(p)} -> ${res}`);
    }
    say(`left: ${t.w.exists(mine) ? `${t.w.portfolio(mine).capital} + owed ${owed(t.w.portfolio(mine))}` : "nothing"}; market status ${t.market().status}`); return got;
  };
  it("no keeper came before the price stopped: the page's own steps bring all of it", async () => { expect(await scene(false)).toBe(true); }, 240_000);
  it("CONTROL 1: a keeper closed the other one while the price was young", async () => { expect(await scene(true)).toBe(true); }, 240_000);
  it("CONTROL 2: no keeper, but somebody ends the market on the chain", async () => { expect(await scene(false, true)).toBe(true); }, 240_000);
});
