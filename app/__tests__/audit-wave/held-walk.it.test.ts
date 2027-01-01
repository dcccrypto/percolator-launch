// @vitest-environment node
/**
 * The promise of held.ts on the REAL programs: whoever is there gets everything out that the chain owes them, however many others stay away for good, by pressing only what the app offers.
 * A crowd of 1 to 40 traders (one side, both, the same size, broke, cut to nothing, empty seats between them), a price that went anywhere and then stops, a market that trades, ends or has
 * ended, one that is on the list or off it. The creator, the owner of a loss buffer and up to three traders press what is offered, as often as it is offered. At the end an outsider who may send
 * every open instruction finds not one atom more for them, no program has refused anything that was offered, and where nothing is short everybody has exactly what was worked out before.
 * Beside it, with a node that fails or answers in part, the end of the market is never offered where the whole answer would not offer it.
 *   LEAN_SDK=<percolator-sdk/lean> LEAN_ELF_DIR=<dir> LEAN_ADDON_ELF_DIR=<dir> LEAN_ORDERS_ELF_DIR=<dir> [WALKS=24] [SEED=1] npx vitest run __tests__/audit-wave/held-walk.it.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }), at: [] as number[] }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; } }));
import { ComputeBudgetProgram, Keypair, Transaction, type PublicKey, type TransactionInstruction, type VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getTransactionDecoder } from "@solana/kit";
import { STATUS, claimResolved, claimable, clearDeadLeg, companions, liquidatePortfolio, resolveMarket, simulateLiquidate, simulateRefresh, startWindDown, type Market, type Portfolio } from "@percolator/lean";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import { UNREAD, readCrowd, wayOf } from "@/lib/engine/addons/held";
import { readBuffers, readLeft } from "@/lib/engine/addons/my-money";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake } from "@/lib/engine/addons/buffer";
import { NOT_NEEDED, planEndMarket, planOf, type planLeave } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { whyNot } from "@/lib/engine/addons/seat/words";
import { lpWays, planSettleOthers, readLiquidity, withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, realWorld, sitDown, walletOf, type RealWorld, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U, DAY = 216_000n, WALKS = Number(process.env.WALKS ?? 24), SEED = Number(process.env.SEED ?? 1), ONLY = process.env.SCENE;
const say = (t: string) => { process.stderr.write(`${t}\n`); };
const rng = (seed: number) => {
  let a = (seed * 0x9e3779b1) >>> 0;
  const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! };
};
type Rng = ReturnType<typeof rng>;
/** one trader: money and size in whole units; `here`: they come back and want their money; `out`: they close at the price it went to, before it stopped */
interface Seat { money: number; qty: number; long: boolean; here?: boolean; out?: boolean; /** they came when the price had turned (`via`) */ later?: boolean }
interface Scene {
  pool: number; seats: Seat[]; /** seats without anything, in front of the others in the node's answer */ empty: number; /** the price goes there, in % of what it was */ to: number; /** ... by way of this */ via?: number;
  /** somebody closes the broke ones while the price is young: the other side is cut */ cut: boolean | "first"; state: "alive" | "dead" | "ending" | "ended"; buffer: number; /** it is on no list any more */ hidden: boolean; /** the price stopped more than a day ago */ late?: boolean;
}
const crowd = (R: Rng, n: number): Seat[] => {
  const sides = R.pick(["long", "short", "equal", "mixed", "mixed"] as const), same = R.chance(0.3) ? R.pick([5, 10]) : 0; let last: Seat | null = null;
  return Array.from({ length: n }, (_, i) => {
    const money = R.pick([20, 100, 500, 1_000, 2_000]), long = sides === "long" || (sides === "equal" ? i % 2 === 0 : sides === "mixed" && R.chance(0.5));
    const s: Seat = sides === "equal" && last && i % 2 ? { ...last, long } : { money, qty: same ? Math.min(same, (money * 1.9) / 100) : (money * (0.3 + R.int(16) / 10)) / 100, long }; last = s; return s;
  });
};
const sceneOf = (seed: number): Scene => {
  const R = rng(seed), n = R.pick([1, 2, 2, 3, 4, 6, 9, 12, 20, 40]), seats = crowd(R, n), here = R.pick([0, 1, 1, 2, 3]);
  for (let i = 0; i < here; i++) { const s = R.pick(seats); s.here = true; s.out = R.chance(0.5); }
  const via = R.chance(0.35) ? R.pick([20, 50, 150, 250]) : undefined; if (via) for (const s of seats) if (R.chance(0.45)) { s.later = true; s.qty = (s.qty * 100) / via; }
  return { pool: R.pick([3_000, 5_000, 50_000, 50_000]), seats, empty: R.chance(0.3) ? 5 + R.int(20) : 0, to: R.pick([35, 60, 85, 100, 101, 110, 130, 200, 330]), cut: R.chance(0.35), state: R.pick(["alive", "dead", "dead", "ending", "ended"] as const), buffer: R.chance(0.4) ? R.pick([50, 2_000]) : 0, hidden: R.chance(0.25), late: R.chance(0.35), via };
};
const of = (n: number, s: Seat): Seat[] => Array.from({ length: n }, () => ({ ...s })), L10: Seat = { money: 2_000, qty: 10, long: true }, S10: Seat = { ...L10, long: false }, plain = { pool: 50_000, empty: 0, to: 100, cut: false, state: "dead", buffer: 0, hidden: false } as const;
/** what the reviewers of 26 Dec found, and what they used to show it */
const SCENES: Record<string, Scene> = {
  "a long and a short of the same size, the pool holds nothing": { ...plain, seats: [{ ...L10, money: 500 }, { ...S10, money: 500 }] },
  "nine longs, +10 %": { ...plain, seats: of(9, L10), to: 110 }, "nine longs, x2": { ...plain, seats: of(9, L10), to: 200 }, "nine longs, x3": { ...plain, seats: of(9, L10), to: 300 },
  "nine longs in a market off the list": { ...plain, seats: of(9, L10), to: 110, hidden: true },
  "a small pool, nine winners, x3.3": { ...plain, pool: 5_000, seats: of(9, { money: 1_000, qty: 1.1, long: true }), to: 330 },
  "the other side cut to nothing, its owner broke too": { ...plain, seats: [{ money: 550, qty: 10, long: true }, { money: 125, qty: 10, long: false, later: true }], via: 20, to: 36, cut: "first", buffer: 2_000 },
  "the other side cut in half, its owner broke too": { ...plain, seats: [{ money: 550, qty: 10, long: true }, { money: 62, qty: 5, long: false, later: true }], via: 20, to: 36, cut: "first", buffer: 2_000 },
  "the other side cut to nothing, and its owner comes": { ...plain, seats: [{ money: 400, qty: 7, long: true }, { money: 410, qty: 7, long: false, here: true }], to: 35, cut: true, buffer: 2_000 },
  "450 empty seats in front of the one who stays away": { ...plain, seats: [{ ...L10 }, { ...L10, here: true, out: true }], to: 118, empty: 450, state: "ending" },
  "a flat winner beside one who can pay": { ...plain, seats: [{ ...L10, here: true, out: true }, { ...S10 }], to: 110 },
  "a flat winner beside a broke one": { ...plain, pool: 5_000, seats: [{ money: 1_000, qty: 5, long: false, here: true, out: true }, { money: 150, qty: 2.5, long: true }], to: 35 },
  "a flat winner in a market off the list": { ...plain, pool: 5_000, seats: [{ money: 1_000, qty: 5, long: false, here: true, out: true }, { money: 150, qty: 2.5, long: true }], to: 35, hidden: true },
  "a flat winner whom thirteen absent pay, five at a time": { ...plain, pool: 4_000, seats: [{ ...S10, qty: 13, money: 4_000, here: true, out: true }, ...of(13, { money: 500, qty: 1.5, long: true })], to: 80 },
  "a flat winner where the market was settled short": { ...plain, pool: 3_000, seats: [{ money: 1_000, qty: 5, long: false, here: true, out: true }, { money: 150, qty: 2.5, long: true }], to: 35, state: "ended" },
  "the other side cut to nothing, its owner can pay": { ...plain, seats: [{ money: 400, qty: 7, long: true }, { money: 4_000, qty: 7, long: false }], to: 35, cut: true, late: true, buffer: 2_000 },
  "a flat winner whom the absent can pay, a day later": { ...plain, pool: 3_000, seats: [{ ...S10, qty: 4, here: true, out: true }, { ...L10, qty: 4 }, { ...L10, qty: 4 }], to: 80, late: true },
  "forty on both sides, three come back": { ...plain, seats: [...of(20, { money: 100, qty: 1.5, long: true }), ...of(17, { money: 200, qty: 1.7, long: false }), { ...L10, here: true }, { ...S10, here: true }, { ...L10, here: true, out: true }], to: 130, buffer: 200 },
};

const legOf = (p: Portfolio, market: PublicKey) => p.legs.find((l) => l.market.equals(market));
interface Person { name: string; key: Keypair; seat?: { address: PublicKey; account: PublicKey } }
async function build(sc: Scene, R: Rng, fixed: boolean) {
  __clearProofsForTest(); __forgetEntriesForTest(); forgetScans(); invalidateReads();
  const s: RealWorld = await realWorld("user", PRICE, BigInt(sc.pool) * U), { w, x, desk, conn } = s, core = w.programs.percolator as PublicKey, pool = x.keys, log: string[] = []; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  const market = (): Market => w.market(x.market), id = x.market.toBase58(), keys = new Map<string, Keypair>([[x.creator.publicKey.toBase58(), x.creator]]);
  const look = () => w.send([RC.crank(w.addons.riskController, { cfg: pool.cfg, market: x.market, lpPortfolio: pool.lpPortfolio })]);
  const tick = (price: bigint) => { w.warp(30n); w.post(x, price); w.crank(x); desk.price = price; };
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); look(); }
  // a node checks no signature in a test run; the programs here do, so whoever the page asks for signs
  const c = conn as unknown as Record<string, (...a: never[]) => unknown>;
  c.simulateTransaction = (async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
    const by = keys.get(tx.message.staticAccountKeys[0]!.toBase58()); if (!by) throw new Error("who asks?");
    const t = new Transaction({ feePayer: by.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...Transaction.populate(tx.message as never, []).instructions); t.sign(by);
    const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never), ok = typeof r.postAccounts === "function";
    if (!ok) { const text = String(r.toString?.() ?? r), m = /InstructionError\((\d+), Custom\((\d+)\)\)/.exec(text); return { value: { err: m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : text.slice(0, 300), logs: [], accounts: null } }; }
    const after = r.postAccounts() as { address: string; data: Uint8Array }[]; return { value: { err: null, logs: [], accounts: o?.accounts?.addresses.map((k) => { const a = after.find((y) => y.address === k); return a ? { data: [Buffer.from(a.data).toString("base64"), "base64"] } : null; }) ?? null } };
  }) as never;
  const people: Person[] = [{ name: "creator", key: x.creator as Keypair }], accounts: PublicKey[] = [], book = (k: PublicKey): Portfolio => w.portfolio(k);
  for (let i = 0; i < sc.empty; i++) { const k = Keypair.generate(), a = Keypair.generate(); w.fund(k.publicKey); w.send(PO.newSeatIxs(pool, { wallet: k.publicKey, portfolio: a.publicKey }), [k, a]).must(); }
  if (sc.buffer) { const k = Keypair.generate(); w.fund(k.publicKey); keys.set(k.publicKey.toBase58(), k); const ata = getAssociatedTokenAddressSync(w.mint.publicKey, k.publicKey), { createAssociatedTokenAccountIdempotentInstruction: make, createTransferInstruction: pay } = await import("@solana/spl-token"), n = BigInt(sc.buffer) * U; w.send([make(k.publicKey, ata, k.publicKey, w.mint.publicKey), pay(w.tokenAccount(k.publicKey, n), ata, k.publicKey, n)], [k]).must(); const p = await planBufferAdd(s.ctx, { market: x.market, owner: k.publicKey, amount: n }); w.send(p.instructions, [k, ...(p.signers as Keypair[])]).must(); people.push({ name: "buffer", key: k }); }
  const sit = async (i: number, q: Seat) => {
    const k = Keypair.generate(); w.fund(k.publicKey); keys.set(k.publicKey.toBase58(), k); let account: PublicKey | null = null; if (i % 3 === 0) tick(market().markPrice);
    try { account = await sitDown({ ...s, wallet: k }, BigInt(q.money) * U, 0n); } catch (e) { throw new Error(`seat: ${(e as Error).message}`); }
    let done = false; for (let part = BigInt(Math.round(q.qty * 1e6)); part > 10_000n && !done; part = (part * 6n) / 10n) done = await order(k, account, q.long, part, false); if (!done) log.push(`no room for ${i}`);
    accounts.push(account); if (q.here) people.push({ name: `trader ${i}${q.out ? " (flat)" : ""}`, key: k, seat: { address: PO.deriveSeat(pool.program, pool.cfg, k.publicKey)[0], account } });
  };
  async function order(k: Keypair, account: PublicKey, buys: boolean, qty: bigint, reduceOnly: boolean): Promise<boolean> {
    const nacl = (await import("tweetnacl")).default, v = (await PO.readSeat(conn, pool, k.publicKey))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, b = PO.orderMessage(o);
    return !!desk.fill({ order: b.toString("base64"), sig: Buffer.from(nacl.sign.detached(b, k.secretKey)).toString("base64"), key: k.publicKey.toBase58(), portfolio: account.toBase58() }).ok;
  }
  const move = (target: bigint) => { for (let i = 0; i < 400 && market().markPrice !== target && market().status === 0; i++) { const cur = market().markPrice, step = (cur * 80n) / 10_000n || 1n; tick(target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step); } };
  for (const [i, q] of sc.seats.entries()) if (!q.later) await sit(i, q);
  if (sc.via) { move((PRICE * BigInt(sc.via)) / 100n); for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, market().markPrice); w.crank(x); look(); } }
  for (const [i, q] of sc.seats.entries()) if (q.later) await sit(i, q);
  move((PRICE * BigInt(sc.to)) / 100n);
  for (const p of people) if (p.name.endsWith("(flat)") && market().status === 0) { const l = legOf(book(p.seat!.account), x.market); if (l?.rawBasis) { w.send([PO.fresh(pool, pool.lpPortfolio)]); const ok = await order(p.key, p.seat!.account, l.sideName === "short", PO.ALL, true); if (!ok) log.push(`${p.name} could not close`); } }
  const broke = (k: PublicKey) => { const r = simulateRefresh(book(k), new Map([[id, market()]]), w.slot); return !r.ok && r.code === 107; };
  if (sc.cut) for (const a of accounts) if (market().status === 0 && legOf(book(a), x.market)?.rawBasis && broke(a) && (sc.cut === "first" ? !log.some((l) => l.startsWith("cut by")) : fixed || R.chance(0.7))) log.push(`cut by ${w.send([liquidatePortfolio(core, { dex: pool.dex, portfolio: a, markets: [x.market] })]).ok}`);
  /** somebody from outside does everything that anybody may do */
  const sweep = (claims = true) => {
    if (!w.exists(x.market) || market().status === 0) return;
    for (const a of [pool.lpPortfolio as PublicKey, ...accounts]) { if (!w.exists(a)) continue; const l = legOf(book(a), x.market); if (!l?.rawBasis) continue; if (broke(a)) w.send([liquidatePortfolio(core, { dex: pool.dex, portfolio: a, markets: [x.market] })]); else w.send([PO.fresh(pool, a), clearDeadLeg(core, { market: x.market, portfolio: a })]); }
    w.send([resolveMarket(core, { market: x.market })]);
    if (claims) for (const a of [pool.lpPortfolio as PublicKey, ...accounts]) { if (!w.exists(a)) continue; const l = legOf(book(a), x.market); if (l && !l.rawBasis) w.send([claimResolved(core, { market: x.market, portfolio: a, place: l.index })]); }
  };
  if (sc.state !== "alive") w.warp(sc.late ? DAY + 9_000n : 9_500n);
  if (sc.state === "ending" || sc.state === "ended") { w.send([startWindDown(core, { market: x.market })]); if (sc.state === "ended") sweep(!fixed && R.chance(0.3)); }
  const ctx: AddonsContext = s.ctx;
  return { ...s, ctx, core, pool, market, people, accounts, log, tick, sweep, book, broke, id };
}
type T = Awaited<ReturnType<typeof build>>;

/** What the chain owes everybody once the price has stopped: every position settled, the market settled, every gain claimed. null: somebody can not pay, so who comes first matters while the market trades */
function owedTo(t: T): { of: (k: PublicKey) => bigint; short: boolean } {
  let m = t.market(), short = false; const after = new Map<string, Portfolio>();
  for (const a of [t.pool.lpPortfolio as PublicKey, ...t.accounts]) {
    const p = t.book(a); if (m.status === STATUS.RESOLVED) { after.set(a.toBase58(), p); continue; }
    const now = new Map([[t.id, { ...m, status: STATUS.WINDDOWN } as Market]]), r = simulateRefresh(p, now, t.w.slot), l = r.ok ? null : simulateLiquidate(p, now, t.w.slot); if (l) short = true; const x = r.ok ? r : l!.ok ? l! : null; if (!x) throw new Error("neither");
    after.set(a.toBase58(), x.portfolio); m = x.markets.get(t.id)!;
  }
  const num = m.status === STATUS.RESOLVED ? m.resolvedNum : m.realizedPool < m.totalPosPnl ? m.realizedPool : m.totalPosPnl, den = m.status === STATUS.RESOLVED ? m.resolvedDen : m.totalPosPnl; if (num < den) short = true;
  return { short, of: (k) => { const p = after.get(k.toBase58())!, g = legOf(p, t.x.market)?.posPnl ?? 0n; return p.capital + p.totalLockedMm + (g > 0n ? claimable({ resolvedNum: num, resolvedDen: den }, g) : 0n); } };
}
/** a node that fails for a part of what it is asked, or leaves something out without a word */
const NODES = ["no list", "a part of the list", "an empty list", "no accounts of others", "others as if they were gone"] as const;
function badNode(t: T, R: Rng, how: (typeof NODES)[number]): { how: string; back: () => void } {
  const c = t.conn as unknown as Record<string, (...a: never[]) => Promise<unknown>>, was = { l: c.getProgramAccounts!, m: c.getMultipleAccountsInfo!, n: c.getMultipleAccountsInfoAndContext! }, others = new Set(t.accounts.map((a) => a.toBase58()));
  if (how === "no list") c.getProgramAccounts = async () => { throw new Error("429 Too Many Requests"); };
  if (how === "a part of the list") c.getProgramAccounts = (async (...a: never[]) => ((await was.l.apply(c, a)) as unknown[]).filter(() => R.chance(0.6))) as never;
  if (how === "an empty list") c.getProgramAccounts = async () => [];
  if (how === "no accounts of others") for (const k of ["getMultipleAccountsInfo", "getMultipleAccountsInfoAndContext"]) { const real = c[k]!; c[k] = (async (...a: never[]) => { if ((a[0] as PublicKey[]).some((q) => others.has(q.toBase58()))) throw new Error("429 Too Many Requests"); return real.apply(c, a); }) as never; }
  if (how === "others as if they were gone") { const real = was.m; c.getMultipleAccountsInfo = (async (...a: never[]) => ((await real.apply(c, a)) as unknown[]).map((q, i) => (others.has((a[0] as PublicKey[])[i]!.toBase58()) && R.chance(0.5) ? null : q))) as never; }
  return { how, back: () => { c.getProgramAccounts = was.l; c.getMultipleAccountsInfo = was.m; c.getMultipleAccountsInfoAndContext = was.n; } };
}

async function walk(name: string, sc: Scene, seed: number, fixed = false) {
  const R = rng(seed + 7_919), t = await build(sc, R, fixed), { w, x, ctx, pool, market, log, people } = t, bad: string[] = [], count: Record<string, number> = {}, gone = new Set<string>(), size = { most: 0, units: 0 };
  const add = (k: string, n = 1) => { count[k] = (count[k] ?? 0) + n; }, wallet = (p: Person) => getAssociatedTokenAddressSync(w.mint.publicKey, p.key.publicKey), has = (p: Person): bigint => (w.exists(wallet(p)) ? w.tokens(wallet(p)) : 0n), had = new Map(people.map((p) => [p.name, has(p)]));
  add(`market ${market().status === 0 ? sc.state : market().statusName}`); if (t.accounts.some(t.broke)) add("somebody broke"); if (legOf(t.book(pool.lpPortfolio), x.market)?.rawBasis) add("the pool holds a side"); else add("the pool holds nothing");
  const open = t.accounts.filter((a) => legOf(t.book(a), x.market)?.rawBasis).length; add(`others with a position: ${open === 0 ? 0 : open < 6 ? "1-5" : open < 13 ? "6-12" : "13-40"}`);
  let owed = owedTo(t), alive = sc.state === "alive"; const started = market().status;
  let pot = ""; const list = R.chance(0.5), short = R.chance(0.5);
  /** the page of each person: what it offers now */
  const offers = async (p: Person, whole = true): Promise<{ steps: string[]; wait?: bigint; how: string }> => {
    invalidateReads();
    if (p.name === "creator") { const st = await readLiquidity(ctx, { cfgAddress: pool.cfg, wallet: p.key.publicKey }); if (whole && st.by === "unread") bad.push("creator: not everybody read, by a node that answers in full"); return { steps: lpWays(st), wait: st.end, how: "panel" }; }
    if (p.name === "buffer") { const s = (await readBuffers(ctx, p.key.publicKey))[0]; if (!s) return { steps: [], how: "buffer" }; const b = bufferState(s); pot = `${b.at}, pays ${"pays" in b ? b.pays : "-"}, worth ${s.worth}, market's buffer ${w.exists(x.market) ? market().buffer : "-"}`; if (s.worth === 0n && w.exists(x.market) && market().buffer === 0n) gone.add("buffer"); /* used up by losses: nothing is owed */ return { steps: b.at === "in" ? ["ask"] : b.at === "ready" && b.pays > 0n ? ["pay"] : [], how: "buffer" }; }
    if (list || sc.hidden || !w.exists(x.market)) { const r = await readLeft(ctx, p.key.publicKey, new Set(), short); if (r.unread) throw new Error("unread"); const q = r.left[0]; return { steps: q?.steps ?? [], wait: q?.endIn, how: "list" }; }
    const v = await readSeatView(ctx, pool, p.key.publicKey), q = v ? waysHere(v, { address: x.market, coreState: market() }, w.slot) : null; return { steps: q?.steps ?? [], wait: q?.endIn, how: "page" };
  };
  /** in a settled market nothing changes any more: what comes out and what is said to be missing are together all that the account has there */
  const settled = (a: PublicKey) => { if (market().status !== STATUS.RESOLVED) return null; const b = t.book(a); return b.capital + b.totalLockedMm + (legOf(b, x.market)?.posPnl ?? 0n); };
  const press = async (p: Person, step: string): Promise<string> => {
    const me = p.key.publicKey, d = { ctx, wallet: walletOf(me), sleep: async () => {} }, refused: unknown[] = [], send = deliver(w, [p.key], (code) => refused.push(code)); invalidateReads();
    net.send = (ixs, signers) => {
      const tx = new Transaction({ feePayer: me, recentBlockhash: w.svm.latestBlockhash() }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ...(ixs as TransactionInstruction[]));
      let bytes = 9_999; try { bytes = 1 + 64 * (1 + signers.length) + tx.compileMessage().serialize().length; } catch { /* too long to be written */ } if (bytes > 1_232) bad.push(`${p.name} ${step}: ${bytes} bytes do not fit`);
      const r = send(ixs, signers) as { ok: boolean; units?: bigint | number }; size.most = Math.max(size.most, bytes); size.units = Math.max(size.units, Number(r.units ?? 0)); return r;
    };
    try {
      if (p.name === "creator") {
        if (step === "withdraw") { const st = await readLiquidity(ctx, { cfgAddress: pool.cfg, wallet: me }), was = has(p), all = settled(pool.lpPortfolio), r = await withdrawPress(d, { cfgAddress: pool.cfg, amount: st.book!.capital }); if (r.kind === "sent") { if (all !== null && has(p) - was + (st.cut ?? 0n) !== all) bad.push(`creator: ${has(p) - was} came, ${st.cut} said to be missing, of ${all}`); if (has(p) - was !== st.book!.capital) return `paid ${has(p) - was}, shown ${st.book!.capital}`; return ""; } return `REFUSED ${"text" in r ? r.text : r.kind}`; }
        await runPlan(d, step, () => (step === "end" ? planEndMarket(ctx, { cfgAddress: pool.cfg, wallet: me }) : planSettleOthers(ctx, { cfgAddress: pool.cfg, wallet: me })));
      } else if (p.name === "buffer") { const s = (await readBuffers(ctx, me))[0]!, b = bufferState(s); await runPlan(d, step, () => (step === "ask" ? planBufferAsk(ctx, { receipt: s.address, owner: me, dex: s.pool.pool.dex }) : planBufferTake(ctx, { receipt: s.address, owner: me, dex: s.pool.pool.dex, ...(b.at === "ready" ? { shown: b.pays } : {}) }))); }
      else {
        const all = step === "take" ? settled(p.seat!.account) : null, was = has(p), flat = !legOf(t.book(p.seat!.account), x.market)?.rawBasis, can = step === "take" && flat && market().status === STATUS.ACTIVE && payable(p.seat!.account); let cut = 0n, more = 0; await runPlan(d, step, async () => { const q = await planOf[step as Step]({ ctx, pool, wallet: me }) as Awaited<ReturnType<typeof planLeave>>; cut = q.cut ?? 0n; more = q.left ?? 0; return q; });
        if (can && !more && w.exists(p.seat!.address)) bad.push(`${p.name}: everybody can pay, and the withdrawal left something in`);
        if (all !== null && !w.exists(p.seat!.address)) { add("a settled market, all of it told"); if (has(p) - was + cut !== all) bad.push(`${p.name}: ${has(p) - was} came, ${cut} said to be missing, of ${all}`); }
      }
      return "";
    } catch (e) { return refused.length ? `REFUSED ${refused.join()}` : whyNot(e); }
  };
  /** a loss buffer's press pays the waiting fees out first: the creator's share of them (three parts: what the protocol's 20 % and the buffer's 12 % leave) reaches their wallet then. Every press of somebody else brings them exactly the share of what it paid out, nothing when it paid nothing */
  const creator = people.find((q) => q.name === "creator")!; let feesToCreator = 0n;
  const pressAndCount = async (p: Person, step: string): Promise<string> => {
    const waiting = () => (w.exists(x.market) ? (market().rewardAccrued as bigint) : 0n), was = has(creator), before = waiting(), why = await press(p, step), came = has(creator) - was, paid = before - waiting();
    if (p !== creator) { const share = paid > 0n ? paid - (paid * 2_000n) / 10_000n - (paid * 1_200n) / 10_000n : 0n; if (came !== share) bad.push(`creator: ${came} came at the press of ${p.name} (${step}), their share of the fees it paid out is ${share}`); feesToCreator += came; }
    return why;
  };
  /** would the gain of this account be paid if everybody who can settle did? Then the end of the market is neither needed nor to be announced */
  const payable = (a: PublicKey): boolean => {
    let m = new Map([[t.id, market()]]); for (const k of [pool.lpPortfolio as PublicKey, ...t.accounts]) if (!k.equals(a) && w.exists(k)) { const r = simulateRefresh(t.book(k), m, w.slot); if (r.ok) m = r.markets; }
    const r = simulateRefresh(t.book(a), m, w.slot); return r.ok && !r.portfolio.legs.some((l) => l.posPnl > 0n);
  };
  const isOut = (p: Person): boolean => (p.name === "creator" ? (() => { const b = t.book(pool.lpPortfolio); return b.capital === 0n && !b.legs.length; })() : p.name === "buffer" ? gone.has("buffer") : !w.exists(p.seat!.address));
  let still = 0;
  for (let round = 0; round < 90 && people.some((p) => !isOut(p)) && still < 14; round++) {
    let did = false, soon: bigint | null = null;
    if (alive) { // somebody keeps the price young, fills what is asked and closes the broke ones; then all of that stops for good
      if (round < 5) { for (let i = 0; i < 4; i++) t.tick(market().markPrice); w.send([PO.fresh(pool, pool.lpPortfolio)]); for (const p of people) if (p.seat && w.exists(p.seat.address)) { const v = await PO.readSeat(t.conn, pool, p.key.publicKey); if (v?.asked) w.send([PO.fresh(pool, p.seat.account), PO.fresh(pool, pool.lpPortfolio), PO.settleClose(pool, { seat: p.seat.address, portfolio: p.seat.account, relayCfg: x.relayCfg, price: x.source })]); } for (const a of t.accounts) if (market().status === 0 && w.exists(a) && legOf(t.book(a), x.market)?.rawBasis && t.broke(a)) w.send([liquidatePortfolio(t.core, { dex: pool.dex, portfolio: a, markets: [x.market] })]); did = true; }
      else { alive = false; w.warp(9_500n); log.push("the price stops"); }
    }
    for (const p of [...people].sort(() => (R.chance(0.5) ? 1 : -1))) {
      if (isOut(p)) continue; const o = await offers(p);
      if (p.seat && (o.steps.includes("end") || o.wait !== undefined) && !legOf(t.book(p.seat.account), x.market)?.rawBasis && payable(p.seat.account)) bad.push(`${p.name}: the end offered or announced, though the others can pay`);
      // the same page while the node fails: the end of the market is not offered, and not sent, unless it is with the whole answer
      for (const how of p.name === "buffer" ? [] : fixed ? NODES : R.chance(0.5) ? [R.pick(NODES)] : []) {
        forgetScans(); const n = badNode(t, R, how), was = market().status, x_ = await offers(p, false).catch(() => null); if (x_?.steps.includes("end") && !o.steps.includes("end")) bad.push(`${p.name}: the end offered with ${n.how}`);
        const holds = !!p.seat && !!legOf(t.book(p.seat.account), x.market)?.rawBasis; // whoever has a position there may end it for that alone, and where only the end pays the page just counts the day down
        if (was === 0 && !holds && !o.steps.includes("end") && (!p.seat || o.wait === undefined)) { await press(p, "end"); if (market().status !== was) bad.push(`${p.name}: the market ended with ${n.how}`); } n.back(); forgetScans(); add(`node: ${n.how}`);
      }
      const step = o.steps.includes("end") && R.chance(0.8) ? "end" : R.chance(0.85) ? o.steps[0] : R.pick(o.steps); if (o.wait && o.wait > 0n && (soon === null || o.wait < soon)) soon = o.wait;
      if (!step) { log.push(`${p.name}: nothing${o.wait !== undefined ? `, end in ${o.wait}` : ""}`); continue; }
      const was = has(p), why = await pressAndCount(p, step), got = has(p) - was; add(`${p.name.split(" ")[0]} ${step}${why ? `: ${why.slice(0, 90)}` : ""}`); log.push(`${p.name} ${o.how} ${step}${got ? ` +${got}` : ""}${why ? `: ${why}` : ""}`);
      if (/^REFUSED|^paid/.test(why) || (!alive && /^Nothing can be withdrawn/.test(why))) bad.push(`${p.name} ${step}: ${why}`); if (!why) did = true; if (p.name === "buffer" && step === "pay" && !why) gone.add("buffer"); if (sc.buffer && step === "pay" && owed.short) owed = { ...owed, short: true };
    }
    still = did || soon !== null ? 0 : still + 1; w.warp(!did && soon !== null ? soon : R.pick([5n, 80n, 2_000n, DAY / 4n])); // the page said how long: they come back then
  }
  // ---- the end: nobody has anything left in there
  const left = people.filter((p) => !isOut(p)).map((p) => p.name); if (left.length) bad.push(`STUCK: ${left.join(", ")}; market ${market().status}, positions ${market().activeLegs}, pool ${t.book(pool.lpPortfolio).capital}${left.includes("buffer") ? `; buffer ${pot}` : ""}`);
  if (market().status === 0) { w.warp(9_500n); w.send([startWindDown(t.core, { market: x.market })]); }
  if (market().status === 1) t.sweep();
  for (const p of people) { const a = p.name === "creator" ? pool.lpPortfolio as PublicKey : p.seat && w.exists(p.seat.address) ? p.seat.account : null; if (!a) continue; const b = t.book(a), more = b.capital + b.totalLockedMm; if (more > 0n) bad.push(`${p.name}: an outsider finds ${more} more`); }
  // ---- exactly what was worked out: where all can pay, or where the market had ended already (then nothing depends on who comes first), and nobody took the buffer out from under it
  const exact = sc.state !== "alive" && (!owed.short || (started !== 0 && !sc.buffer)); add(exact ? "amounts compared" : "amounts depend on who comes first");
  if (exact) for (const p of people) { if (p.name === "buffer") continue; const want = p.name === "creator" ? owed.of(pool.lpPortfolio) + feesToCreator : owed.of(p.seat!.account), got = has(p) - had.get(p.name)!; if (got !== want) bad.push(`${p.name}: got ${got}, owed ${want}`); }
  const bads = [...new Set(bad)]; say(`${bad.length ? "BAD " : "ok  "}${name}: ${sc.seats.length} seats, ${sc.empty} empty, pool ${sc.pool}, to ${sc.via ? `${sc.via} and then ` : ""}${sc.to}, ${sc.state}${sc.cut ? ", cut" : ""}${sc.hidden ? ", off the list" : ""}${sc.buffer ? `, buffer ${sc.buffer}` : ""}; ${size.most} bytes, ${size.units} units | ${log.join(" | ").slice(0, bad.length ? 6_000 : 700)}${bad.length ? `\n     -> ${bads.join("\n     -> ")}` : ""}`);
  return { bad, count };
}
afterEach(() => { vi.restoreAllMocks(); invalidateReads(); forgetScans(); });

describe.skipIf(!SDK)("whoever is there gets everything out by what the app offers, however many others stay away", () => {
  for (const [i, [name, sc]] of Object.entries(SCENES).entries()) if (!ONLY || name.includes(ONLY)) it(name, async () => { expect((await walk(name, sc, 1_000 + i, true)).bad).toEqual([]); }, 600_000);
  if (WALKS && !ONLY) it(`${WALKS} random crowds from seed ${SEED}`, async () => {
    const bad: string[] = [], all: Record<string, number> = {};
    for (let i = 0; i < WALKS; i++) { const seed = SEED + i, r = await walk(`seed ${seed}`, sceneOf(seed), seed).catch((e: Error) => ({ bad: [`${e.message.slice(0, 300)} ${(e.stack ?? "").split("\n").slice(1, 5).join(" ").slice(0, 500)}`], count: {} as Record<string, number> })); for (const [k, n] of Object.entries(r.count)) all[k] = (all[k] ?? 0) + n; bad.push(...r.bad.map((b) => `seed ${seed}: ${b}`)); }
    say(Object.entries(all).sort().map(([k, n]) => `${String(n).padStart(5)}  ${k}`).join("\n")); expect(bad.map((b) => b.slice(0, 600)).slice(0, 20)).toEqual([]);
  }, 3_600_000);
});
describe.skipIf(!SDK || (!!ONLY && ONLY !== "rule"))("one line of the rule each: what it answers where only that line knows", () => {
  const scene = (sc: Scene, n = 1) => build(sc, rng(n), true), liquidity = async (t: T) => { invalidateReads(); forgetScans(); const c = await readCrowd(t.ctx, t.pool as never); return { c, w: wayOf(c, t.pool.lpPortfolio)! }; };
  const dead = (n: number): Scene => ({ ...plain, seats: [{ money: 400, qty: 7, long: true }, ...of(n, { money: 1_000, qty: 7 / n, long: false })], to: 35, cut: true, late: true, buffer: 2_000 });
  it("a node that leaves the pool's records out: nobody can say, and nothing is offered on it", async () => {
    const t = await scene(dead(2)), full = await liquidity(t); expect(full.c.allRecords).toBe(true); expect(full.c.records.length).toBeGreaterThan(0); expect(full.w.by).toBeNull(); expect(full.w.steps.length).toBeGreaterThan(0);
    const c = t.conn as unknown as Record<string, (...a: never[]) => Promise<unknown>>, was = c.getProgramAccounts!;
    c.getProgramAccounts = (async (...a: never[]) => ((a[0] as PublicKey).equals(t.pool.program) ? [] : was.apply(c, a))) as never;
    const r = await liquidity(t); expect(r.c.whole).toBe(true); expect(r.c.allRecords).toBe(false); expect(r.w.by).toBe("unread"); expect(r.w.locked).toBe(true);
    const st = await readLiquidity(t.ctx, { cfgAddress: t.pool.cfg, wallet: t.x.creator.publicKey }); expect(lpWays(st)).not.toContain("end");
    await expect(planEndMarket(t.ctx, { cfgAddress: t.pool.cfg, wallet: t.x.creator.publicKey })).rejects.toThrow(UNREAD);
    c.getProgramAccounts = was; await expect(planEndMarket(t.ctx, { cfgAddress: t.pool.cfg, wallet: t.x.creator.publicKey })).rejects.toThrow(NOT_NEEDED);
  }, 600_000);
  it("nothing is left of the position, but its owner owes more than they have: the end of the market, not a withdrawal that is refused", async () => {
    const base = SCENES["the other side cut to nothing, its owner broke too"]!; // and a winner who has left: the pool has no gain of its own that says the same
    const t = await scene({ ...base, seats: [...base.seats, { money: 4_000, qty: 60, long: true, later: true, here: true, out: true }], late: true }), { c, w } = await liquidity(t);
    say(`${t.log.join(" | ")}; records ${c.records.map((r) => r.raw)}; books ${c.books.map((b) => { const l = legOf(b.book, t.x.market); return `${b.address.equals(t.pool.lpPortfolio) ? "pool" : "seat"} ${l?.sideName} ${l?.rawBasis} worth ${l ? companions.riskExit.worthOf(c.market, l) : 0n} ${simulateRefresh(b.book, new Map([[t.id, c.market]]), c.slot).ok}`; }).join(", ")}; ${w.by}`);
    expect(legOf(c.books.find((b) => b.address.equals(t.pool.lpPortfolio))!.book, t.x.market)?.posPnl ?? 0n).toBe(0n); expect(w.by).toBe("end"); expect(w.locked).toBe(true);
  }, 600_000);
  for (const [n, first] of [[4, "withdraw"], [8, "settle"], [10, "settle"]] as const) it(`${n + 1} of the others with their records: what goes in front of a withdrawal fits into its transaction`, async () => {
    const t = await scene(dead(n)), { w, c } = await liquidity(t), { w: vm, x } = t, me = x.creator as Keypair, sent: { bytes: number; ok: boolean; others: number }[] = []; expect(w.by).toBeNull(); expect(c.records.length).toBe(n + 1);
    net.send = (ixs, signers) => {
      const list = ixs as TransactionInstruction[], tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: vm.svm.latestBlockhash() }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ...list);
      let bytes = 9_999; try { bytes = 1 + 64 * (1 + signers.length) + tx.compileMessage().serialize().length; } catch { /* too long to be written */ }
      const r = deliver(vm, [me])(ixs, signers) as { ok: boolean; code?: unknown }; sent.push({ bytes, ok: r.ok, others: t.accounts.filter((a) => list.some((q) => q.keys.some((k) => k.pubkey.equals(a)))).length }); return r;
    };
    const d = { ctx: t.ctx, wallet: walletOf(me.publicKey), sleep: async () => {} }, press = async () => { invalidateReads(); forgetScans(); const st = await readLiquidity(t.ctx, { cfgAddress: t.pool.cfg, wallet: me.publicKey }), step = lpWays(st)[0]; if (step === "withdraw") await withdrawPress(d, { cfgAddress: t.pool.cfg, amount: st.book!.capital }); else if (step) await runPlan(d, step, () => planSettleOthers(t.ctx, { cfgAddress: t.pool.cfg, wallet: me.publicKey })); return step; };
    const steps: unknown[] = []; for (let i = 0; i < 6 && t.book(t.pool.lpPortfolio).capital > 0n; i++) steps.push(await press());
    say(`${steps.join()} ${JSON.stringify(sent)}`); expect(steps[0]).toBe(first); expect(t.book(t.pool.lpPortfolio).capital).toBe(0n); expect(sent.filter((q) => q.bytes > 1_232 || !q.ok)).toEqual([]);
  }, 600_000);
});
