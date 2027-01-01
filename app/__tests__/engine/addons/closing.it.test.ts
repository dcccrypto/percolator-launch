// @vitest-environment node
/**
 * "Close what is left" of a market past its closing date, by the button's own press (views/closing.ts through runPlan), on the REAL programs: who is closed, at what price, what the creator's vault and whoever presses have after it.
 * closing.test.tsx holds what is asked and said, on a faked chain. Needs the SDK's checkout and the program files (see real-world.ts); the "Real program rows" workflow runs it on the files that devnet runs and on those of the next update.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => void), sent: 0 }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { net.send!(a.instructions, a.signers ?? []); net.sent++; return "sig"; } }));
import { ComputeBudgetProgram, Keypair, Transaction, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, companions } from "@percolator/lean";
import { planBufferAdd, readBuffers } from "@/lib/engine/addons/buffer";
import { planPayoutFirst } from "@/lib/engine/addons/launcher/earnings";
import { planWireSize } from "@/lib/engine/addons/views/enable";
import { NOBODY_LEFT, NONE_TAKEN, NOT_CLOSED_YET, planCloseHolders, readHolders, sendCloseHolders } from "@/lib/engine/addons/views/closing";
import { NOTICE_SECS, lockOf, noticeIx } from "@/lib/engine/addons/views/lock";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { poolOf } from "@/lib/engine/addons/seat/read";
import { lpWays, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest, parseOwnedRiskCfg } from "@/lib/engine/addons/views/rc";
import { ENGINE_TX_COMPUTE_UNITS } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, inFourParts, realWorld, sayTheBuilds, sitDown, walletOf } from "./real-world";
import list from "../../../scripts/real-rows/real-rows.json";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
const PRICE = 100n * U, DAY = 86_400n, po = companions.poolOrders;
/** the RiskControllers that these rows know, by the hash of the file. `lastDay`: from a day after the end on it closes at the mark, however far the token's price is from it */
const BUILDS: Record<string, { name: string; lastDay: boolean }> = {
  b2caba494a366e7289ee564d79badfa54f8b27e20ef02e067e0157900a4d8414: { name: "program update 1", lastDay: false },
  e6019585dfe8bebf503255c0538084e2513e2ce438ebb69eb550b40e09c23d4c: { name: "program update 2", lastDay: true },
};
const build = (() => {
  if (!SDK) return undefined;
  const sha = createHash("sha256").update(readFileSync(join(process.env.LEAN_ORDERS_ELF_DIR!, "risk_controller.so"))).digest("hex"), b = BUILDS[sha];
  if (!b) throw new Error(`RiskController ${sha} is not in BUILDS: say there by which rule it closes`);
  // the workflow says which run this is: then it has to be that one's file
  const run = process.env.ROWS_ON, named = (run === "next" ? list.next : list).programs.find((q) => q.name === "risk_controller")!.sha256;
  if (run && sha !== named) throw new Error(`this run is for the ${run} programs, and the RiskController it loaded is ${sha}, not ${named}`);
  return b;
})();
interface Spec { long: boolean; /** at the price of the start, $100 */ usd: number; /** what the wallet puts behind it */ behind: number }
interface Seat extends Spec { k: Keypair; at: PublicKey }
const L = (usd: number, behind = usd * 2): Spec => ({ long: true, usd, behind }), S = (usd: number, behind = usd * 2): Spec => ({ long: false, usd, behind });
const fresh = () => { invalidateReads(); forgetScans(); };
/** a market with a vault of $10,000 and these positions, its fee split in four parts as every launch on devnet has it */
async function world(specs: Spec[]) {
  __clearProofsForTest(); fresh(); net.sent = 0;
  const s = await inFourParts(() => realWorld("user", PRICE, 10_000n * U)), { w, x, ctx, desk } = s, creator = x.creator as Keypair, seats: Seat[] = [];
  for (const q of specs) { const k = Keypair.generate(); w.fund(k.publicKey); w.tick(x, PRICE, 3n); seats.push({ k, ...q, at: await sitDown({ ...s, wallet: k }, BigInt(q.behind) * U, (BigInt(q.usd) * U) / 100n, q.long) }); }
  const worth = (p: PublicKey): bigint => { const b = w.portfolio(p); return b.capital + b.totalLockedMm + b.legs.reduce((n: bigint, l: Any) => n + l.posPnl, 0n); };
  const isOpen = (q: Seat): boolean => w.portfolio(q.at).legs.some((l: Any) => l.market.equals(x.market) && l.rawBasis > 0n && l.sideName !== "flat");
  /** what everybody has at the market's price of now. For that what was won or lost has to be in the books: it is put there, read, and everything is set back, so the button meets books that nobody touched */
  const state = () => {
    const held = [x.keys.lpPortfolio, ...seats.map((q) => q.at)].filter((p) => w.portfolio(p).legs.length), books = held.map((at) => ({ at, ix: po.fresh(x.keys, at) as TransactionInstruction }));
    const before = [...new Set(books.flatMap(({ ix }) => ix.keys.filter((m) => m.isWritable).map((m) => m.pubkey.toBase58())))].map((k) => w.svm.getAccount(k)) as Any[];
    for (let i = 0; i < 2; i++) for (const { at, ix } of books) if (w.portfolio(at).legs.length) w.send([ix]).must();
    const open = seats.map(isOpen), got = { seats: seats.map((q) => worth(q.at)), open, vault: worth(x.keys.lpPortfolio), dex: w.tokens(w.vault) as bigint, mark: w.mark(x) as bigint, left: seats.filter((_, i) => open[i]).map((q) => `${q.long ? "L" : "S"}${q.usd}`) };
    for (const a of before) { const { exists: _e, ...acc } = a; w.svm.setAccount(acc); expect(Buffer.from(w.svm.getAccount(a.address).data).equals(Buffer.from(a.data))).toBe(true); }
    return got;
  };
  /** the chain's clock is at `unix`; no slot passes, so no price gets older */
  const at = (unix: bigint) => { w.start.time += unix - (w.time as bigint); w.warp(0n); expect(w.time).toBe(unix); };
  const notice = (): bigint => { const t = w.time as bigint; w.send([noticeIx(w.addons.riskController, { cfg: x.keys.cfg, creator: creator.publicKey })], [creator]).must(); const end = lockOf(w.data(x.keys.cfg))!.end!; expect(end).toBe(t + NOTICE_SECS); return end; };
  const tick = (price: bigint, n = 1, slots = 20n) => { desk.price = price; for (let i = 0; i < n; i++) w.tick(x, price, slots); };
  /** with the lines that lib/tx puts in front (heap, compute limit, priority fee); whoever presses pays for it and is the only one who signs */
  const sendAs = (by: Keypair) => (ixs: unknown[], signers: unknown[] = []) => {
    const t = new Transaction({ feePayer: by.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10 }), ...(ixs as TransactionInstruction[]));
    t.sign(by, ...(signers as Keypair[])); const r = w.sendSigned(t) as { ok: boolean; code: number | null; logs: string }; if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)} ${r.logs.slice(0, 300)}`);
  };
  /** what the program itself answers to a close of everybody here, whatever the page says: null = taken */
  const bare = async (by: Keypair): Promise<string | null> => {
    fresh(); const { list: all } = await readHolders(ctx, x.keys.cfg); expect(all).toHaveLength(seats.length);
    try { sendAs(by)([po.closeUnder(x.keys, { relayCfg: x.relayCfg, source: x.source, seats: all.map((h) => ({ seat: h.seat, portfolio: h.portfolio })) })]); return null; } catch (e) { return /0x[0-9a-f]+/.exec((e as Error).message)![0]; }
  };
  const plan = (by: PublicKey) => { fresh(); return planCloseHolders(ctx, { cfgAddress: x.keys.cfg, wallet: by }); };
  /** the button: what it did, or what it said */
  const press = async (by: Keypair) => {
    fresh(); const sent = net.sent, sol = w.lamportsOf(by.publicKey) as bigint; net.send = sendAs(by); let closes = 0, said: string | null = null, steps = 0;
    try { const r = await sendCloseHolders({ ctx, wallet: walletOf(by.publicKey), sleep: async () => {} }, "x", { cfgAddress: x.keys.cfg }); closes = r.plan.closes; steps = r.plan.instructions.length; } catch (e) { said = (e as Error).message; }
    return { closes, said, steps, sent: net.sent - sent, paid: sol - (w.lamportsOf(by.publicKey) as bigint) };
  };
  const purseOf = (k: PublicKey) => { const a = getAssociatedTokenAddressSync(w.mint.publicKey, k); return w.exists(a) ? (w.tokens(a) as bigint) : 0n; };
  /** everybody who was closed takes the money out with the app's own "Withdraw": all that `b` says they have arrives in the wallet */
  const allOut = async (b: { seats: bigint[] }) => {
    const info = await ctx.conn.getAccountInfo(x.keys.cfg, "confirmed"), cfg = parseOwnedRiskCfg(ctx, info, "risk cfg"), pool = poolOf(ctx, x.keys.cfg, cfg, cfg.marketId);
    for (const [i, q] of seats.entries()) {
      // a gain comes into the account with one press and out with the next
      for (let n = 0; n < 4 && b.seats[i]! - purseOf(q.k.publicKey) > 5n; n++) { fresh(); const p = await planLeave({ ctx, pool, wallet: q.k.publicKey }); sendAs(q.k)(p.instructions, p.signers); w.warp(2n); }
      const got = purseOf(q.k.publicKey); expect(got, `${q.long ? "L" : "S"}${q.usd} takes out`).toBeGreaterThanOrEqual(b.seats[i]! - 5n); expect(got).toBeLessThanOrEqual(b.seats[i]! + 5n);
    }
  };
  /** the creator takes all of the vault out: what the page offers, and what the programs do */
  const creatorOut = async () => {
    fresh(); const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }), all = st.book!.capital, had = purseOf(creator.publicKey), ways = lpWays(st);
    let code: unknown = null; const p = await planLpWithdraw(ctx, { owner: creator.publicKey, st, amount: all }); deliver(w, [creator], (c) => { code = c; })(p.instructions, p.signers);
    return { ways, all, code, came: purseOf(creator.publicKey) - had };
  };
  return { ...s, creator, seats, purseOf, allOut, state, at, notice, tick, sendAs, bare, plan, press, creatorOut };
}
type World = Awaited<ReturnType<typeof world>>;
type State = ReturnType<World["state"]>;
const NOTHING = { closes: 0, steps: 0, sent: 0, paid: 0n }, ONE_TX = { said: null, sent: 1, paid: 5_010n /* lamports: the signature, and the priority fee of sendAs */ };
/**
 * Between `a` and `b` positions were closed and nothing else happened: each seat has what it had, moved with the mark to that of the close; a seat that was closed up to `worst` basis points of its position less. What the seats
 * lost the vault has, less the trading fee of at most 0.1 % of the positions that were closed; and no money left the dex.
 */
function paidAtTheMark(t: World, a: State, b: State, worst = 0n) {
  const size = (q: Seat) => (BigInt(q.usd) * b.mark) / 100n, closed = t.seats.map((_, i) => a.open[i]! && !b.open[i]!), sum = (l: bigint[]) => l.reduce((x, y) => x + y, 0n); expect(closed).toContain(true);
  t.seats.forEach((q, i) => {
    const moved = a.open[i] ? (BigInt(q.usd) * (q.long ? 1n : -1n) * (b.mark - a.mark)) / 100n : 0n, lost = a.seats[i]! + moved - b.seats[i]!, name = `${q.long ? "L" : "S"}${q.usd}`;
    expect(lost, name).toBeGreaterThanOrEqual(-5n); expect(lost, name).toBeLessThanOrEqual((closed[i] ? (size(q) * worst) / 10_000n : 0n) + 5n);
  });
  const fee = sum(a.seats) + a.vault - sum(b.seats) - b.vault;
  expect(fee).toBeGreaterThanOrEqual(-5n); expect(fee).toBeLessThanOrEqual(sum(t.seats.filter((_, i) => closed[i]).map(size)) / 1_000n + 5n); expect(b.dex).toBe(a.dex);
}
afterEach(() => { vi.restoreAllMocks(); fresh(); });
const T = 240_000;

describe.skipIf(!SDK)("close what is left, on the real programs", () => {
  it("one second before the date nobody is closed and nothing is sent, and the program passes everybody over too; at the second itself everybody is", async () => {
    const t = await world([L(600), S(200)]), by = t.wallet, end = t.notice(); t.at(end - 60n); t.tick(PRICE, 3, 5n); t.at(end - 1n); const a = t.state();
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOT_CLOSED_YET }); expect(await t.bare(by)).toBeNull(); expect(t.state()).toEqual(a);
    expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1056, came: 0n });
    t.at(end); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 2, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b); await t.allOut(b);
  }, T);
  it("a stranger presses: everybody can take out what the position was worth, the stranger pays the network's fee alone, and the creator's vault is free", async () => {
    const t = await world([L(1500), L(300), S(900)]), by = t.wallet; t.at(t.notice()); t.tick(PRICE + U, 3); const a = t.state(); expect(a.mark).toBe(PRICE + U);
    expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1036, came: 0n }); // positions hold it
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 3, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    expect(t.purseOf(by.publicKey)).toBe(0n); // no money of the market came to whoever pressed
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOBODY_LEFT });
    const out = await t.creatorOut(); expect(out).toEqual({ ways: ["withdraw"], all: b.vault, code: null, came: b.vault }); expect(t.state().seats).toEqual(b.seats); await t.allOut(b); // the seats' money does not wait for the vault's
  }, T);
  it("whoever presses holds the smallest of nine: closed by the first press, with six of the largest; the second press closes the rest", async () => {
    const t = await world([L(300), L(310), L(320), L(330), S(300), S(310), S(320), S(330), L(30)]), by = t.seats[8]!.k; t.at(t.notice()); t.tick(PRICE + U / 2n, 3);
    const a = t.state(); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left).toEqual(["L300", "S300"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 2, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c); await t.allOut(c);
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOBODY_LEFT });
  }, T);
  it("from a day after the date a press closes both sides together", async () => {
    const t = await world([...Array(5)].flatMap(() => [L(310), S(300)]).concat(L(30))), by = t.seats[10]!.k; t.at(t.notice() + DAY); t.tick(PRICE, 3);
    const a = t.state(); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left.sort()).toEqual(["L310", "L310", "S300", "S300"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c); await t.allOut(c);
  }, T);
  it.each([["at the date", 0n, false], ["within the first day after it", DAY - 3_600n, false], ["a day after it", DAY, true]] as const)("the token's price runs 30 percent ahead of the mark, %s", async (_when, after, late) => {
    const t = await world([...Array(5)].flatMap(() => [L(310), S(300)]).concat(L(30))), by = t.seats[10]!.k, far = 130n * U; t.at(t.notice() + after); t.tick(PRICE, 2); t.tick(far, 1, 25n);
    const a = t.state(); expect(a.mark).toBeLessThan(101n * U);
    if (late && build!.lastDay) { // at the mark, up to 1 % worse
      expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left.sort()).toEqual(["L310", "L310", "S300", "S300"]); paidAtTheMark(t, a, b, 100n);
      expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c, 100n); await t.allOut(c); return;
    }
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(a);
    // the mark gets there: then they go
    for (let n = 0; n < 200 && t.state().mark < far; n++) t.tick(far, 1, 25n); const b = t.state(); expect(b.mark).toBe(far); expect(b.left).toHaveLength(11);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const c = t.state(); expect(c.left.sort()).toEqual(late ? ["L310", "L310", "S300", "S300"] : ["S300", "S300", "S300", "S300"]); /* in the first day the largest first */ paidAtTheMark(t, b, c);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const d = t.state(); expect(d.left).toEqual([]); paidAtTheMark(t, c, d); await t.allOut(d); // the longs won 30 %, and have it
  }, 600_000);
  it("nobody brought the price on chain for 40 minutes: the press brings it itself and closes four; with no new price anywhere it closes nobody", async () => {
    const t = await world([L(500), L(400), S(300), S(200), L(100)]), by = t.wallet; t.at(t.notice()); t.tick(PRICE, 2); t.w.warp(6_000n); const dead = t.state();
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(dead);
    t.w.post(t.x, PRICE + U / 2n); const a = t.state(); expect(a.mark).toBe(PRICE); // the feed has one, the market does not
    const p = await t.press(by); expect(p).toMatchObject({ ...ONE_TX, closes: 4 }); expect(p.steps).toBeGreaterThan(1); const b = t.state(); expect(b.mark).toBe(PRICE + U / 2n); expect(b.left).toEqual(["L100"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 1, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c); await t.allOut(c);
  }, T);
  it("the seven days pass in steps of 20 minutes with the positions open, and nobody touched an account in them: the creator presses and takes the vault out", async () => {
    const t = await world([L(1200), S(800), L(200)]), end = t.notice(); for (let i = 0; (t.w.time as bigint) < end; i++) t.tick(PRICE + (BigInt(i % 40) * U) / 10n, 1, 3_000n); t.tick(PRICE + 2n * U, 10);
    const a = t.state(); expect(a.left).toHaveLength(3); expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1036, came: 0n });
    expect(await t.press(t.creator)).toEqual({ ...ONE_TX, closes: 3, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    await t.allOut(b);
    expect(await t.creatorOut()).toEqual({ ways: ["withdraw"], all: b.vault, code: null, came: b.vault });
  }, 600_000);
  it("two press at the same time: the second transaction goes through, closes nobody twice and costs its sender the network's fee", async () => {
    const t = await world([L(500), S(300)]), two = Keypair.generate(); t.w.fund(two.publicKey); t.at(t.notice()); t.tick(PRICE, 2); const a = t.state(), p = await t.plan(t.wallet.publicKey), q = await t.plan(two.publicKey);
    t.sendAs(t.wallet)(p.instructions); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    const sol = t.w.lamportsOf(two.publicKey) as bigint; t.sendAs(two)(q.instructions); expect(t.state()).toEqual(b); expect(sol - (t.w.lamportsOf(two.publicKey) as bigint)).toBe(5_010n);
  }, T);
  it("the seven largest wait for the price and two small ones have little margin left: the same press goes on to those two, and what they lose the vault has", async () => {
    const t = await world([L(300), S(300), L(300), S(300), L(300), S(300), L(300), S(150, 130), S(150, 130)]), by = t.wallet, far = 220n * U, small = [7, 8]; t.at(t.notice()); t.tick(PRICE, 2);
    // first nobody goes: the mark is far behind, and all have enough behind them. Then the shorts' is used up
    let a = t.state(), p: Awaited<ReturnType<typeof t.press>> = { ...NOTHING, said: null }, refused = 0;
    for (let i = 0; i < 200 && !p.sent; i++) { t.tick(far, 1, 10n); if ((t.w.mark(t.x) as bigint) < 140n * U) continue; a = t.state(); p = await t.press(by); if (!p.sent) { refused++; expect(p).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(a); } }
    expect(refused).toBeGreaterThan(0); expect(p).toEqual({ ...ONE_TX, closes: 2, steps: 1 }); const b = t.state(); expect(b.open).toEqual(t.seats.map((_, i) => !small.includes(i))); expect(a.mark).toBeLessThan(far); paidAtTheMark(t, a, b, 1_000n);
    // under the margin line (10 % of the position) the close takes all that is left, as the page says it can (CAN_TAKE_ALL); paidAtTheMark holds that the vault has it
    for (const i of small) { expect(a.seats[i]! * 10n).toBeLessThan((150n * a.mark) / 100n); expect(a.seats[i]).toBeGreaterThan(20n * U); expect(b.seats[i]).toBe(0n); }
  }, T);
});

/** a market past its date with a stake of $190 in its buffer, fees that wait ($245.50 of them, of which 16 % are the stakers'), and among the positions some that owe more than they have */
async function owing(specs: Spec[], o: { /** seconds after the date */ later?: bigint; stake?: bigint; fees?: bigint } = {}) {
  const t = await world(specs), { w, x, ctx } = t, mint = w.mint.publicKey as PublicKey; await sayTheBuilds(t);
  const someone = (usd: bigint) => { const k = Keypair.generate(), at = getAssociatedTokenAddressSync(mint, k.publicKey); w.fund(k.publicKey); const src = w.tokenAccount(k.publicKey, usd); w.send([createAssociatedTokenAccountIdempotentInstruction(k.publicKey, at, k.publicKey, mint), createTransferInstruction(src, at, k.publicKey, usd)], [k]).must(); return k; };
  const staking = async (usd: bigint) => { const k = someone(usd); fresh(); const p = await planBufferAdd(ctx, { market: x.market, owner: k.publicKey, amount: usd }, true); t.sendAs(k)(p.instructions, p.signers); return k; };
  const worthOf = async (k: Keypair): Promise<bigint> => { fresh(); return (await readBuffers(ctx, k.publicKey))[0]!.worth; };
  const buffer = () => w.market(x.market).buffer as bigint, waiting = () => w.market(x.market).rewardAccrued as bigint;
  /** the payout as a stranger sends it: the price helper, or "Claim" */
  const payOut = async () => { fresh(); const k = someone(U), p = await planPayoutFirst(ctx, { market: x.market, payer: k.publicKey }); if (p) t.sendAs(k)(p.instructions); return !!p; };
  const setFees = (to: bigint) => { const d = w.data(x.market) as Buffer, v = w.data(w.vault) as Buffer; v.writeBigUInt64LE(v.readBigUInt64LE(64) + to - d.readBigUInt64LE(MktOff.rewardAccrued), 64); d.writeBigUInt64LE(to, MktOff.rewardAccrued); w.setData(x.market, w.programs.percolator, d); w.setData(w.vault, TOKEN_PROGRAM_ID, v); fresh(); };
  const staker = await staking(o.stake ?? 190n * U); setFees(U); await payOut(); // the market has paid before, as every market with a dollar of fees has
  t.at(t.notice() + (o.later ?? 0n)); const to = 175n * U; for (let i = 0; i < 300 && (w.mark(x) as bigint) !== to; i++) t.tick(to, 1, 25n); expect(w.mark(x)).toBe(to);
  setFees(o.fees ?? 245_500_000n); const had = buffer();
  /** each transaction that a press sends, as the chain sees it */
  const txs: { paying: boolean; closes: number; bytes: number; who: string[]; opens: number }[] = [], launcher = ctx.dep.launcher!.program as PublicKey;
  const seatsIn = (c: TransactionInstruction) => t.seats.filter((q) => c.keys.some((k) => k.pubkey.equals(q.at))).map((q) => `${q.long ? "L" : "S"}${q.usd}`).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const watch = (by: Keypair, before?: () => void, codes?: string[]) => { const send = t.sendAs(by); net.send = (ixs, signers) => { const l = ixs as TransactionInstruction[], close = l.find((i) => i.programId.equals(w.addons.riskController) && i.data[0] === 22)!; before?.(); try { send(ixs, signers); } catch (e) { codes?.push(/0x[0-9a-f]+/.exec((e as Error).message)![0]); throw e; } txs.push({ who: seatsIn(close), opens: l.filter((i) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).length, paying: l.some((i) => i.programId.equals(launcher)), closes: (close.keys.length - 8) / 3, bytes: planWireSize({ label: "", instructions: l, signers: [] }, by.publicKey) }); }; };
  const go = async (by: Keypair, before?: () => void, codes?: string[]) => { fresh(); txs.length = 0; watch(by, before, codes); const sol = w.lamportsOf(by.publicKey) as bigint; const r = await sendCloseHolders({ ctx, wallet: walletOf(by.publicKey), sleep: async () => {} }, "x", { cfgAddress: x.keys.cfg }); return { txs: [...txs], first: txs[0]!.who, closes: r.plan.closes, paid: sol - (w.lamportsOf(by.publicKey) as bigint) }; };
  return { ...t, someone, staking, worthOf, buffer, waiting, payOut, setFees, staker, had, go };
}
describe.skipIf(!SDK)("fees wait and a position owes more than it has, on the real programs", () => {
  /** what the short of $1,000 owes at $175 beyond the money behind it: its entry fee and $750 are gone from $600 */
  const DEBT = 161n * U, S1000 = S(1000, 600), FEES = 245_500_000n;
  const openNow = (t: Awaited<ReturnType<typeof owing>>) => t.seats.flatMap((q) => { const l = t.w.portfolio(q.at).legs.find((y: Any) => y.rawBasis > 0n && y.sideName !== "flat"); return l ? [`${q.long ? "L" : "S"}${q.usd}`] : []; });
  const near = (a: bigint, b: bigint) => { expect(a).toBeGreaterThanOrEqual(b - 5n); expect(a).toBeLessThanOrEqual(b + 5n); };
  it("those who owe nothing are closed first, then the payout and the close of the one who owes go in one transaction, and the sums in the buffer after it", async () => {
    const t = await owing([S1000, L(900), S(200)]); expect(t.waiting()).toBe(FEES); let w = 0n;
    const r = await t.go(t.wallet, () => { w = t.waiting(); }), part = (w * 1_600n) / 10_000n; expect(openNow(t)).toEqual([]); expect(w - FEES).toBeLessThan(2n * U); // (with the fees of the closes that went first)
     const has = await t.worthOf(t.staker), held = t.buffer(); await t.staking(10n * U); await t.payOut(); expect(await t.worthOf(t.staker)).toBeGreaterThanOrEqual(t.had + part - DEBT - 1_000n); near(held, t.had + part - DEBT); expect(held - has).toBeLessThan(1_000n); // (the first 1,000 shares are nobody's)
    expect(r).toMatchObject({ closes: 1, paid: 10_020n, txs: [{ paying: false, who: ["S200", "L900"] }, { paying: true, who: ["S1000"] }] });
  }, T);
  it("somebody else pays the fees out between the test run and the transaction: the payout is refused (909), and everybody is closed all the same", async () => {
    const t = await owing([S1000, L(900), S(200)]), k = t.someone(U); fresh(); const p = (await planPayoutFirst(t.ctx, { market: t.x.market, payer: k.publicKey }))!; let once = 0, w = 0n;
    const r = await t.go(t.wallet, () => { if (once++ === 1) { w = t.waiting(); t.sendAs(k)(p.instructions); } }); expect(once).toBe(3); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 2], [false, 1]]); expect(openNow(t)).toEqual([]); near(t.buffer(), t.had + (w * 1_600n) / 10_000n - DEBT);
  }, T);
  it("the creator's token account goes to another key between the two: the payout is refused (908), and everybody is closed all the same; the fees go on waiting", async () => {
    const t = await owing([S1000, L(900), S(200)]), at = getAssociatedTokenAddressSync(t.w.mint.publicKey, t.creator.publicKey), codes: string[] = []; let once = 0;
    const r = await t.go(t.wallet, () => { if (once++ === 1) { const d = Buffer.from(t.w.data(at)); Keypair.generate().publicKey.toBuffer().copy(d, 32); t.w.setData(at, TOKEN_PROGRAM_ID, d); } }, codes); expect(codes).toEqual(["0x38c"]); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 2], [false, 1]]); expect(openNow(t)).toEqual([]); expect(t.waiting()).toBeGreaterThanOrEqual(FEES); near(t.buffer(), t.had - DEBT);
  }, T);
  it.each([["at the date", 0n], ["a day after it", DAY]] as const)("four of eleven owe more than they have, %s: one press closes the seven others, then three of the four with the payout, then the last", async (_when, later) => {
    const t = await owing([L(200), L(150), ...Array(4).fill(S(100, 60)), L(140), S(50), S(40), L(30), S(20)], { later }), all = t.seats.length; const r = await t.go(t.wallet);
    expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 7], [true, 3], [false, 1]]); expect(all).toBe(11); expect(openNow(t)).toEqual([]); expect(r.first).not.toContain("S100"); expect(r.txs[1]!.bytes).toBeLessThanOrEqual(1_232);
  }, T);
  it("more than seven who owe nothing, a day after the date: one press closes them in two transactions and goes on to the payout with those who owe", async () => {
    const t = await owing([S(100, 60), L(150), S(120), L(130), S(100, 60), L(100), S(80), L(90), S(100, 60), L(60), S(60), L(40)], { later: DAY }), r = await t.go(t.wallet); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 7], [false, 2], [true, 3]]);
    expect(r.txs[2]!.who).toEqual(["S100", "S100", "S100"]); expect(openNow(t)).toEqual([]); expect(t.w.market(t.x.market).status).toBe(0); expect(r.paid).toBe(15_030n);
  }, T);
  it("whoever presses and owes nothing is in the first transaction", async () => {
    const t = await owing([L(200), L(150), S(100, 60), S(100, 60), S(100, 60), S(20)]), r = await t.go(t.seats[5]!.k); expect(r.first).toEqual(["S20", "L150", "L200"]); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 3], [true, 3]]); expect(openNow(t)).toEqual([]);
  }, T);
  it("the price on chain is 40 minutes old: the press brings it in front of those who owe nothing, and the payout with the others goes directly after", async () => {
    const t = await owing([S(100, 60), L(90), S(100, 60), S(100, 60), L(40), S(20)]); t.w.warp(6_000n); t.w.post(t.x, 175n * U); const r = await t.go(t.wallet);
    expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 3], [true, 3]]); expect(r.first).toEqual(["S20", "L40", "L90"]); expect(openNow(t)).toEqual([]); expect(Math.max(...r.txs.map((x) => x.bytes))).toBeLessThanOrEqual(1_232);
  }, T);
  it.each([["the smallest", [S(500), L(450), L(320), S(310, 186)], "S310"], ["the largest", [S(500, 300), L(450), L(320), S(310)], "S500"], ["the third of five", [S(500), L(450), S(400, 240), L(320), S(310)], "S400"]] as const)("what one owes is more than the buffer has, with the fees too, and ends the market, %s: the others are closed first, then the payout with that one, and nobody stays open", async (_which, specs, last) => {
    const t = await owing([...specs], { stake: 5n * U }), r = await t.go(t.wallet); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, specs.length - 1], [true, 1]]); expect(r.txs[1]!.who).toEqual([last]);
    expect(openNow(t)).toEqual([]); expect([t.w.market(t.x.market).status, t.buffer()]).toEqual([1, 0n]);
  }, T);
  it("no fees wait, a day after the date, seven who owe and seven who do not: a press takes both sides by turns, as without any who owe", async () => {
    const t = await owing([...Array(7)].flatMap(() => [S(100, 60), L(100)]), { later: DAY, fees: 0n }), r = await t.go(t.wallet); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 7]]); expect([3, 4]).toContain(r.first.filter((n) => n === "S100").length);
  }, T);
  it("the creator has closed the account for their fees: whoever presses opens it again; for less than a dollar of the stakers' it is not done", async () => {
    for (const [fees, opens] of [[245_500_000n, true], [6n * U, false]] as const) {
      const t = await owing([S1000, L(900), S(200)], { fees }), at = getAssociatedTokenAddressSync(t.w.mint.publicKey, t.creator.publicKey), a = t.w.svm.getAccount(at.toBase58()) as Any; const { exists: _e, ...acc } = a; t.w.svm.setAccount({ ...acc, data: new Uint8Array(0), lamports: 0n, space: 0n, programAddress: "11111111111111111111111111111111" });
      const r = await t.go(t.wallet), rent = t.w.svm.minimumBalanceForRentExemption(165n) as bigint; expect(openNow(t)).toEqual([]); expect(r.txs.map((x) => x.paying)).toEqual(opens ? [false, true] : [false]); expect(r.paid).toBe(BigInt(r.txs.length) * 5_010n + (opens ? rent : 0n)); expect(r.txs.at(-1)!.opens).toBe(opens ? 1 : 0);
    }
  }, T);
  it("fees wait and nobody owes more than they have: seven in one transaction as always, no payout in it, and the buffer stays as it is", async () => {
    const t = await owing([L(200), L(150), S(100), S(90), L(80), S(70), L(60), S(50)]), r = await t.go(t.wallet); expect(r.txs.map((x) => [x.paying, x.closes])).toEqual([[false, 7]]); expect(t.buffer()).toBe(t.had); expect(openNow(t)).toHaveLength(1);
  }, T);
});
