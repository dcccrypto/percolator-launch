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
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { NOBODY_LEFT, NONE_TAKEN, NOT_CLOSED_YET, planCloseHolders, readHolders } from "@/lib/engine/addons/views/closing";
import { NOTICE_SECS, lockOf, noticeIx } from "@/lib/engine/addons/views/lock";
import { lpWays, planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { ENGINE_TX_COMPUTE_UNITS } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, realWorld, sitDown, walletOf } from "./real-world";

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
  return b;
})();
interface Spec { long: boolean; /** at the price of the start, $100 */ usd: number; /** what the wallet puts behind it */ behind: number }
interface Seat extends Spec { k: Keypair; at: PublicKey }
const L = (usd: number, behind = usd * 2): Spec => ({ long: true, usd, behind }), S = (usd: number, behind = usd * 2): Spec => ({ long: false, usd, behind });
const fresh = () => { invalidateReads(); forgetScans(); };
/** a market with a vault of $10,000 and these positions */
async function world(specs: Spec[]) {
  __clearProofsForTest(); fresh(); net.sent = 0;
  const s = await realWorld("user", PRICE, 10_000n * U), { w, x, ctx, desk } = s, creator = x.creator as Keypair, seats: Seat[] = [];
  for (const q of specs) { const k = Keypair.generate(); w.fund(k.publicKey); w.tick(x, PRICE, 3n); seats.push({ k, ...q, at: await sitDown({ ...s, wallet: k }, BigInt(q.behind) * U, (BigInt(q.usd) * U) / 100n, q.long) }); }
  /** what was won or lost up to now is in the books */
  const book = () => { for (let i = 0; i < 2; i++) for (const p of [x.keys.lpPortfolio, ...seats.map((q) => q.at)]) if (w.portfolio(p).legs.length) w.send([po.fresh(x.keys, p)]).must(); };
  const worth = (p: PublicKey): bigint => { const b = w.portfolio(p); return b.capital + b.totalLockedMm + b.legs.reduce((n: bigint, l: Any) => n + l.posPnl, 0n); };
  const isOpen = (q: Seat) => w.portfolio(q.at).legs.some((l: Any) => l.market.equals(x.market) && l.rawBasis > 0n && l.sideName !== "flat");
  const left = () => seats.filter(isOpen).map((q) => `${q.long ? "L" : "S"}${q.usd}`);
  const state = () => { book(); return { seats: seats.map((q) => worth(q.at)), vault: worth(x.keys.lpPortfolio), dex: w.tokens(w.vault) as bigint, mark: w.mark(x) as bigint, left: left() }; };
  /** the chain's clock is at `unix`; no slot passes, so no price gets older */
  const at = (unix: bigint) => { w.start.time += unix - (w.time as bigint); w.warp(0n); expect(w.time).toBe(unix); };
  const notice = (): bigint => { const t = w.time as bigint; w.send([noticeIx(w.addons.riskController, { cfg: x.keys.cfg, creator: creator.publicKey })], [creator]).must(); const end = lockOf(w.data(x.keys.cfg))!.end!; expect(end).toBe(t + NOTICE_SECS); return end; };
  const tick = (price: bigint, n = 1, slots = 20n) => { desk.price = price; for (let i = 0; i < n; i++) w.tick(x, price, slots); };
  /** the transaction as lib/tx makes it: whoever presses pays for it and is the only one who signs */
  const sendAs = (by: Keypair) => (ixs: unknown[], signers: unknown[] = []) => {
    const t = new Transaction({ feePayer: by.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10 }), ...(ixs as TransactionInstruction[]));
    t.sign(by, ...(signers as Keypair[])); const r = w.sendSigned(t) as { ok: boolean; code: number | null; logs: string }; if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)} ${r.logs.slice(0, 300)}`);
  };
  /** what the program itself answers to a close of everybody here, whatever the page says: null = taken */
  const bare = async (by: Keypair): Promise<string | null> => {
    fresh(); const { list } = await readHolders(ctx, x.keys.cfg);
    try { sendAs(by)([po.closeUnder(x.keys, { relayCfg: x.relayCfg, source: x.source, seats: list.map((h) => ({ seat: h.seat, portfolio: h.portfolio })) })]); return null; } catch (e) { return /0x[0-9a-f]+/.exec((e as Error).message)![0]; }
  };
  const plan = (by: PublicKey) => { fresh(); return planCloseHolders(ctx, { cfgAddress: x.keys.cfg, wallet: by }); };
  /** the button: what it did, or what it said */
  const press = async (by: Keypair) => {
    fresh(); const sent = net.sent, sol = w.lamportsOf(by.publicKey) as bigint; net.send = sendAs(by); let closes = 0, said: string | null = null, steps = 0;
    try { const r = await runPlan({ ctx, wallet: walletOf(by.publicKey), sleep: async () => {} }, "x", () => planCloseHolders(ctx, { cfgAddress: x.keys.cfg, wallet: by.publicKey })); closes = (r.plan as { closes?: number }).closes!; steps = r.plan.instructions.length; } catch (e) { said = (e as Error).message; }
    return { closes, said, steps, sent: net.sent - sent, paid: sol - (w.lamportsOf(by.publicKey) as bigint) };
  };
  /** the creator takes all of the vault out: what the page offers, and what the programs do */
  const creatorOut = async () => {
    fresh(); const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }), all = st.book!.capital, a = getAssociatedTokenAddressSync(w.mint.publicKey, creator.publicKey), purse = () => (w.exists(a) ? (w.tokens(a) as bigint) : 0n), had = purse(), ways = lpWays(st);
    let code: unknown = null; const p = await planLpWithdraw(ctx, { owner: creator.publicKey, st, amount: all }); deliver(w, [creator], (c) => { code = c; })(p.instructions, p.signers);
    return { ways, all, code, came: purse() - had };
  };
  return { ...s, creator, seats, left, state, at, notice, tick, sendAs, bare, plan, press, creatorOut };
}
type World = Awaited<ReturnType<typeof world>>;
type State = ReturnType<World["state"]>;
const NOTHING = { closes: 0, steps: 0, sent: 0, paid: 0n }, ONE_TX = { said: null, sent: 1, paid: 5_010n /* lamports: the signature, and the priority fee of sendAs */ };
/**
 * Between `a` and `b` positions were closed and nothing else happened: each seat has what its position was worth at the mark of the close, or up to `worst` basis points of the position less; what the seats lost the vault has, less
 * the trading fee of 0.1 % on what it took over; and no money left the dex.
 */
function paidAtTheMark(t: World, a: State, b: State, worst = 0n) {
  const lost = t.seats.map((q, i) => { const units = BigInt(q.usd) * (q.long ? 1n : -1n); return a.seats[i]! + (units * (b.mark - a.mark)) / 100n - b.seats[i]!; });
  t.seats.forEach((q, i) => { const most = (BigInt(q.usd) * b.mark * worst) / 1_000_000n; expect(lost[i], `${q.long ? "L" : "S"}${q.usd}`).toBeGreaterThanOrEqual(-5n); expect(lost[i], `${q.long ? "L" : "S"}${q.usd}`).toBeLessThanOrEqual(most + 5n); });
  const sum = (l: bigint[]) => l.reduce((x, y) => x + y, 0n), fee = sum(a.seats) + a.vault - sum(b.seats) - b.vault, size = t.seats.reduce((n, q) => n + (BigInt(q.usd) * b.mark) / 100n, 0n);
  expect(fee).toBeGreaterThanOrEqual(-5n); expect(fee).toBeLessThanOrEqual(size / 1_000n + 5n); expect(b.dex).toBe(a.dex);
}
afterEach(() => { vi.restoreAllMocks(); fresh(); });
const T = 240_000;

describe.skipIf(!SDK)("close what is left, on the real programs", () => {
  it("one second before the date nobody is closed and nothing is sent, and the program passes everybody over too; at the second itself everybody is", async () => {
    const t = await world([L(600), S(200)]), by = t.wallet, end = t.notice(); t.at(end - 60n); t.tick(PRICE, 3, 5n); t.at(end - 1n); const a = t.state();
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOT_CLOSED_YET }); expect(await t.bare(by)).toBeNull(); expect(t.state()).toEqual(a);
    expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1056, came: 0n });
    t.at(end); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 2, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
  }, T);
  it("a stranger presses: everybody gets what the position is worth, the stranger pays the network's fee alone, and the creator's vault is free", async () => {
    const t = await world([L(1500), L(300), S(900)]), by = t.wallet; t.at(t.notice()); t.tick(PRICE + U, 3); const a = t.state(); expect(a.mark).toBe(PRICE + U);
    expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1036, came: 0n }); // positions hold it
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 3, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    expect(t.w.exists(getAssociatedTokenAddressSync(t.w.mint.publicKey, by.publicKey))).toBe(false); // no money of the market came to whoever pressed
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOBODY_LEFT });
    const out = await t.creatorOut(); expect(out).toEqual({ ways: ["withdraw"], all: b.vault, code: null, came: b.vault }); expect(t.state().seats).toEqual(b.seats);
  }, T);
  it("whoever presses holds the smallest of nine: closed by the first press, with six of the largest; the second press closes the rest", async () => {
    const t = await world([L(300), L(310), L(320), L(330), S(300), S(310), S(320), S(330), L(30)]), by = t.seats[8]!.k; t.at(t.notice()); t.tick(PRICE + U / 2n, 3);
    const a = t.state(); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left).toEqual(["L300", "S300"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 2, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c);
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NOBODY_LEFT });
  }, T);
  it("from a day after the date a press closes both sides together", async () => {
    const t = await world([...Array(5)].flatMap(() => [L(310), S(300)]).concat(L(30))), by = t.seats[10]!.k; t.at(t.notice() + DAY); t.tick(PRICE, 3);
    const a = t.state(); expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left.sort()).toEqual(["L310", "L310", "S300", "S300"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c);
  }, T);
  it.each([["at the date", 0n, false], ["shortly before a day after it", DAY - 200n, false], ["a day after it", DAY, true]] as const)("the token's price runs 30 percent ahead of the mark, %s", async (_when, after, late) => {
    const t = await world([...Array(5)].flatMap(() => [L(310), S(300)]).concat(L(30))), by = t.seats[10]!.k, far = 130n * U; t.at(t.notice() + after); t.tick(PRICE, 2); t.tick(far, 1, 25n);
    const a = t.state(); expect(a.mark).toBeLessThan(101n * U);
    if (late && build!.lastDay) { // at the mark, up to 1 % worse
      expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const b = t.state(); expect(b.left.sort()).toEqual(["L310", "L310", "S300", "S300"]); paidAtTheMark(t, a, b, 100n);
      expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c, 100n); return;
    }
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(a);
    // the mark gets there: then they go
    for (let n = 0; n < 200 && t.state().mark < far; n++) t.tick(far, 1, 25n); const b = t.state(); expect(b.mark).toBe(far); expect(b.left).toHaveLength(11);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 7, steps: 1 }); const c = t.state(); expect(c.left).toHaveLength(4); expect(c.left).not.toContain("L30"); paidAtTheMark(t, b, c);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 4, steps: 1 }); const d = t.state(); expect(d.left).toEqual([]); paidAtTheMark(t, c, d);
  }, 600_000);
  it("nobody brought the price on chain for 40 minutes: the press brings it itself and closes four; with no new price anywhere it closes nobody", async () => {
    const t = await world([L(500), L(400), S(300), S(200), L(100)]), by = t.wallet; t.at(t.notice()); t.tick(PRICE, 2); t.w.warp(6_000n); const dead = t.state();
    expect(await t.press(by)).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(dead);
    t.w.post(t.x, PRICE + U / 2n); const a = t.state(); expect(a.mark).toBe(PRICE); // the feed has one, the market does not
    const p = await t.press(by); expect(p).toMatchObject({ ...ONE_TX, closes: 4 }); expect(p.steps).toBeGreaterThan(1); const b = t.state(); expect(b.mark).toBe(PRICE + U / 2n); expect(b.left).toEqual(["L100"]); paidAtTheMark(t, a, b);
    expect(await t.press(by)).toEqual({ ...ONE_TX, closes: 1, steps: 1 }); const c = t.state(); expect(c.left).toEqual([]); paidAtTheMark(t, b, c);
  }, T);
  it("the seven days pass slot by slot with the positions open, and the creator presses and takes the vault out", async () => {
    const t = await world([L(1200), S(800), L(200)]), end = t.notice(); for (let i = 0; (t.w.time as bigint) < end; i++) t.tick(PRICE + (BigInt(i % 40) * U) / 10n, 1, 3_000n); t.tick(PRICE + 2n * U, 10);
    const a = t.state(); expect(a.left).toHaveLength(3); expect(await t.creatorOut()).toMatchObject({ ways: [], code: 1036, came: 0n });
    expect(await t.press(t.creator)).toEqual({ ...ONE_TX, closes: 3, steps: 1 }); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    expect(await t.creatorOut()).toEqual({ ways: ["withdraw"], all: b.vault, code: null, came: b.vault });
  }, 600_000);
  it("two press at the same time: the second transaction goes through, closes nobody twice and costs its sender the network's fee", async () => {
    const t = await world([L(500), S(300)]), two = Keypair.generate(); t.w.fund(two.publicKey); t.at(t.notice()); t.tick(PRICE, 2); const a = t.state(), p = await t.plan(t.wallet.publicKey), q = await t.plan(two.publicKey);
    t.sendAs(t.wallet)(p.instructions); const b = t.state(); expect(b.left).toEqual([]); paidAtTheMark(t, a, b);
    const sol = t.w.lamportsOf(two.publicKey) as bigint; t.sendAs(two)(q.instructions); expect(t.state()).toEqual(b); expect(sol - (t.w.lamportsOf(two.publicKey) as bigint)).toBe(5_010n);
  }, T);
  it("a seat with little margin left is closed while the other one waits for the price, and does not go under zero", async () => {
    const t = await world([L(450), S(400, 347)]), by = t.seats[1]!.k, far = 220n * U; t.at(t.notice()); t.tick(PRICE, 2);
    // the first presses take nobody: the mark is far behind and both have enough behind them. Then the short's is used up
    let a = t.state(), p: Awaited<ReturnType<typeof t.press>> = { ...NOTHING, said: null };
    for (let i = 0; i < 200 && !p.closes; i++) { t.tick(far, 1, 10n); a = t.state(); if (a.mark < 140n * U) continue; p = await t.press(by); if (!p.closes) { expect(p).toEqual({ ...NOTHING, said: NONE_TAKEN }); expect(t.state()).toEqual(a); } }
    expect(p).toMatchObject(ONE_TX); const b = t.state(); expect(b.left).toEqual(["L450"]); expect(a.mark).toBeLessThan(far);
    expect(b.seats[1]).toBeGreaterThanOrEqual(0n); expect(b.seats[0]).toBe(a.seats[0]); paidAtTheMark(t, a, b, 1_000n); // up to 10 % of the position, and here that is all it had
  }, T);
});
