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
const say = (...a: unknown[]) => process.stdout.write(`ROW ${build?.name} ${a.map((v) => (typeof v === "string" ? v : JSON.stringify(v, (_k, q) => (typeof q === "bigint" ? `${q}` : q)))).join(" ")}\n`);

interface Seat { k: Keypair; long: boolean; usd: number; at: PublicKey }
const L = (usd: number) => ({ long: true, usd }), S = (usd: number) => ({ long: false, usd });
const fresh = () => { invalidateReads(); forgetScans(); };
/** a market with a vault of $10,000 and these positions, each with twice its size behind it */
async function world(specs: { long: boolean; usd: number }[]) {
  __clearProofsForTest(); fresh(); net.sent = 0;
  const s = await realWorld("user", PRICE, 10_000n * U), { w, x, ctx, desk } = s, creator = x.creator as Keypair, seats: Seat[] = [];
  for (const q of specs) { const k = Keypair.generate(); w.fund(k.publicKey); w.tick(x, PRICE, 3n); seats.push({ k, ...q, at: await sitDown({ ...s, wallet: k }, BigInt(q.usd * 2) * U, (BigInt(q.usd) * U) / 100n, q.long) }); }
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
    t.sign(by, ...(signers as Keypair[])); const r = w.sendSigned(t) as { ok: boolean; code: number | null; logs: string; units: bigint }; say("  tx", t.serialize().length, "bytes", String(r.units), "units"); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)} ${r.logs.slice(0, 300)}`);
  };
  const plan = (by: PublicKey) => { fresh(); return planCloseHolders(ctx, { cfgAddress: x.keys.cfg, wallet: by }); };
  /** the button: what it did, or what it said */
  const press = async (by: Keypair) => {
    fresh(); const sent = net.sent, sol = w.lamportsOf(by.publicKey) as bigint; net.send = sendAs(by); let closes = 0, said: string | null = null, steps = 0;
    try { const r = await runPlan({ ctx, wallet: walletOf(by.publicKey), sleep: async () => {} }, "x", () => planCloseHolders(ctx, { cfgAddress: x.keys.cfg, wallet: by.publicKey })); closes = (r.plan as { closes?: number }).closes!; steps = r.plan.instructions.length; } catch (e) { said = (e as Error).message; }
    return { closes, said, steps, sent: net.sent - sent, paid: sol - (w.lamportsOf(by.publicKey) as bigint) };
  };
  const creatorOut = async () => {
    fresh(); const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }), all = st.book!.capital, a = getAssociatedTokenAddressSync(w.mint.publicKey, creator.publicKey), purse = () => (w.exists(a) ? (w.tokens(a) as bigint) : 0n), had = purse(), ways = lpWays(st);
    let code: unknown = null, ok = false; try { const p = await planLpWithdraw(ctx, { owner: creator.publicKey, st, amount: all }); ok = deliver(w, [creator], (c) => { code = c; })(p.instructions, p.signers).ok; } catch (e) { code = (e as Error).message; }
    return { ways, all, ok, code, came: purse() - had };
  };
  return { ...s, creator, seats, book, worth, left, state, at, notice, tick, sendAs, plan, press, creatorOut };
}
type World = Awaited<ReturnType<typeof world>>;
const usd = (n: bigint) => (Number(n) / 1e6).toFixed(6);
const sum = (l: bigint[]) => l.reduce((a, b) => a + b, 0n);
const show = (tag: string, a: ReturnType<World["state"]>, b: ReturnType<World["state"]>, seats: Seat[]) => say(tag, "| mark", usd(a.mark), "->", usd(b.mark), "| vault", usd(a.vault), "->", usd(b.vault), "| all", usd(sum(a.seats) + a.vault), "->", usd(sum(b.seats) + b.vault), "| dex tokens", b.dex - a.dex, "| seats", seats.map((q, i) => `${q.long ? "L" : "S"}${q.usd}:${usd(b.seats[i]! - a.seats[i]!)}`).join(" "), "| left", b.left.join(",") || "-");
afterEach(() => { vi.restoreAllMocks(); fresh(); });
const T = 240_000;

describe.skipIf(!SDK)("close what is left, on the real programs", () => {
  it("before", async () => {
    const t = await world([L(600), S(200)]), by = t.wallet, end = t.notice(); t.tick(PRICE, 2); t.at(end - 1n); const a = t.state(); expect(t.w.time).toBe(end - 1n);
    say("before", await t.press(by)); const h = await readHolders(t.ctx, t.x.keys.cfg); say("holders", h.whole, h.list.map((q) => `${q.side} ${q.notional}`));
    const bare = companions.poolOrders.closeUnder(t.x.keys, { relayCfg: t.x.relayCfg, source: t.x.source, seats: h.list.map((q) => ({ seat: q.seat, portfolio: q.portfolio })) } as Any); try { t.sendAs(by)([bare]); say("bare ok"); } catch (e) { say("bare", (e as Error).message.slice(0, 200)); }
    show("before", a, t.state(), t.seats); say("creator", await t.creatorOut());
    t.at(end); const b = t.state(); say("at end", await t.press(by)); show("at end", b, t.state(), t.seats);
  }, T);
  it("stranger", async () => {
    const t = await world([L(1500), L(300), S(900)]), by = t.wallet; t.at(t.notice()); t.tick(PRICE + U, 3); const a = t.state(); say("creator held", await t.creatorOut());
    say("press", await t.press(by)); const b = t.state(); show("stranger", a, b, t.seats); say("again", await t.press(by)); say("creator out", await t.creatorOut()); show("out", b, t.state(), t.seats);
  }, T);
  it("presser smallest of nine", async () => {
    const t = await world([L(300), L(310), L(320), L(330), S(300), S(310), S(320), S(330), L(30)]), by = t.seats[8]!.k; t.at(t.notice()); t.tick(PRICE + U / 2n, 3);
    for (let i = 0; i < 3; i++) { const a = t.state(); say("press", i, await t.press(by)); show(`nine ${i}`, a, t.state(), t.seats); t.tick(PRICE + U / 2n); }
  }, T);
  it("far", async () => {
    for (const off of [0n, DAY - 200n, DAY + 10n]) { const t = await world([...[1, 2, 3, 4, 5].flatMap(() => [L(300), S(300)]), L(30)]), by = t.seats[10]!.k; t.at(t.notice() + off); t.tick(PRICE, 2); t.book(); t.tick(130n * U, 1, 25n);
      for (let i = 0; i < 3; i++) { const a = t.state(); say("press", off, i, await t.press(by)); show(`far ${off} ${i}`, a, t.state(), t.seats); t.tick(130n * U); }
      for (let n = 0; n < 400 && (t.w.mark(t.x) as bigint) < 1299n * U / 10n; n++) t.tick(130n * U, 1, 25n); for (let i = 0; i < 2; i++) { const a = t.state(); say("caught up", i, await t.press(by)); show(`caught ${off} ${i}`, a, t.state(), t.seats); t.tick(130n * U); } }
  }, 600_000);
  it("old price", async () => {
    const t = await world([L(500), L(400), S(300), S(200), L(100)]), by = t.wallet; t.at(t.notice()); t.w.warp(6_000n); t.w.post(t.x, 101n * U);
    for (let i = 0; i < 3; i++) { const a = { ...t.state() }; say("press", i, await t.press(by)); show(`old ${i}`, a, t.state(), t.seats); }
    const u = await world([L(500), S(200)]); u.at(u.notice()); u.w.warp(6_000n); say("dead feed", await u.press(u.wallet), u.left());
  }, T);
  it("a week in slots, the creator presses", async () => {
    const t = await world([L(1200), S(800), L(200)]), end = t.notice(); let p = PRICE; for (let i = 0; (t.w.time as bigint) < end; i++) { p = PRICE + (BigInt(i % 40) * U) / 10n; t.tick(p, 1, 3_000n); if (i % 50 === 0) t.book(); } t.tick(p, 10);
    const a = t.state(); say("creator held", await t.creatorOut()); say("press", await t.press(t.creator)); const b = t.state(); show("week", a, b, t.seats); say("creator out", await t.creatorOut());
  }, 600_000);
  it("two at once", async () => {
    const t = await world([L(500), S(300)]), one = Keypair.generate(); t.w.fund(one.publicKey); t.at(t.notice()); t.tick(PRICE, 2); const a = t.state(), p = await t.plan(t.wallet.publicKey), q = await t.plan(one.publicKey);
    t.sendAs(t.wallet)(p.instructions); const b = t.state(); show("one", a, b, t.seats); try { t.sendAs(one)(q.instructions); say("second ok"); } catch (e) { say("second", (e as Error).message); } show("two", b, t.state(), t.seats);
  }, T);
  it("names", () => { expect([NOBODY_LEFT, NONE_TAKEN, NOT_CLOSED_YET].every(Boolean)).toBe(true); });
});
