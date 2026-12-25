// @vitest-environment node
/**
 * The promise of way-out.ts on the REAL programs: whatever state a seat is in, a person who only presses what the page offers gets everything out. Seats are put into random states (open, partly
 * closed, a close asked, one asked by the pool, both at once, a pool with money for a part only, flat with a gain that is not paid, a side cut to nothing, somebody who owes more than they have, no price any more, the market winding down, resolved), with and without somebody
 * else looking after the market, then left by the steps of `readLeft` (the portfolio's list) or `waysHere` (the market's page) and by nothing else, until the seat is closed.
 * Needs the SDK's checkout and the program files; no chain runs:
 *   LEAN_SDK=<percolator-sdk/lean> LEAN_ELF_DIR=<dir> LEAN_ADDON_ELF_DIR=<dir> LEAN_ORDERS_ELF_DIR=<dir> [WALKS=60] [SEED=1] npx vitest run __tests__/engine/addons/way-out-walk.it.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { MktOff, clearDeadLeg, closeMarket, companions, liquidatePortfolio, resolveMarket, simulateRefresh, startWindDown, type Market, type Portfolio } from "@percolator/lean";
/** the network, and nothing else, is replaced: what the page plans goes through its own runPlan and sendPlan */
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }) }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; } }));
import { runPlan } from "@/lib/engine/addons/context";
import { readLeft } from "@/components/lean/addons/ClosedSeats";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { readSeatView, seatAfter } from "@/lib/engine/addons/seat/read";
import { nothingLeft, waysHere, type Step } from "@/lib/engine/addons/seat/way-out";
import { PART_CLOSED, PART_ONLY, closeSaid, whyNot } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { deliver, realWorld, walletOf } from "./real-world";

const SDK = process.env.LEAN_SDK, WALKS = Number(process.env.WALKS ?? 60), SEED = Number(process.env.SEED ?? 1), U = 1_000_000n, PRICE = 100n * U + 37n;
const po = companions.poolOrders;
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world is not in its package, so it has no types here */
type Any = any;
const rng = (seed: number) => {
  let a = seed >>> 0;
  const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! };
};

async function world(kind: "user" | "verified") { const s = await realWorld(kind, PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000); return s; }
type W = Awaited<ReturnType<typeof world>>;
const legOf = (p: Portfolio, market: PublicKey) => p.legs.find((l) => l.market.toBase58() === market.toBase58());

async function walk(seed: number) {
  const R = rng(seed), kind = R.chance(0.7) ? "user" as const : "verified" as const; __clearProofsForTest(); invalidateReads();
  const s: W = await world(kind), { w, x, wallet, desk, conn, ctx } = s, log: string[] = [`seed ${seed} ${kind}`], money = BigInt(R.pick([100, 100, 1_000, 5_000])) * U, me = wallet.publicKey, core = w.programs.percolator;
  const account = Keypair.generate(), src = w.tokenAccount(me, money), pool = x.keys;
  w.send([...po.newSeatIxs(pool, { wallet: me, portfolio: account.publicKey }), ...(await w.client.deposit({ portfolio: account.publicKey, depositor: me, sourceToken: src, amount: money }))], [wallet, account]).must();
  const book = (): Portfolio => w.portfolio(account.publicKey), leg = () => legOf(book(), x.market), size = () => leg()?.rawBasis ?? 0n;
  const market = (): Market => w.market(x.market), seat = async () => (await po.readSeat(conn, pool, me))!, status = () => (w.exists(x.market) ? market().status : null);
  let feed = true, price = PRICE, forced = false, helper = R.chance(0.4); const foe = R.chance(0.4);
  const tick = (slots = 5n) => { if (!feed || status() !== 0) return w.warp(slots); w.warp(slots); w.post(x, price); w.crank(x); };
  /** a signed order, filled by two price servers */
  const orders = async (buys: boolean, qty: bigint, reduceOnly = false) => {
    tick(); desk.price = price; const v = await seat(), o = { seat: v.address, seq: v.seq, qty, worst: buys ? price * 2n : price / 2n, buys, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
    const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64"), key: me.toBase58(), portfolio: account.publicKey.toBase58() }); return r.ok || r.code;
  };
  /** somebody on the other side with nearly as much: the pool holds next to nothing, and with little money of its own it can take over only a part */
  const rival = Keypair.generate(), theirs = Keypair.generate(); let full: bigint | null = null; w.fund(rival.publicKey);
  const poolHas = (v: bigint) => { const d = w.data(pool.lpPortfolio); d.writeBigUInt64LE(v, 104); w.setData(pool.lpPortfolio, core, d); };
  const against = async () => {
    const l = leg(); if (!l?.rawBasis || full !== null || !feed || status() !== 0 || w.exists(po.deriveSeat(pool.program, pool.cfg, rival.publicKey)[0])) return "-";
    const cash = 5_000n * U, to = rival.publicKey; tick(); w.send([...po.newSeatIxs(pool, { wallet: to, portfolio: theirs.publicKey }), ...(await w.client.deposit({ portfolio: theirs.publicKey, depositor: to, sourceToken: w.tokenAccount(to, cash), amount: cash }))], [rival, theirs]).must();
    const buys = l.sideName === "short", v = (await po.readSeat(conn, pool, to))!, o = { seat: v.address, seq: v.seq, qty: (l.rawBasis * 9n) / 10n, worst: buys ? price * 2n : price / 2n, buys, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
    const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, rival.secretKey)).toString("base64"), key: to.toBase58(), portfolio: theirs.publicKey.toBase58() }); if (!r.ok) return r.code;
    const has = w.portfolio(pool.lpPortfolio).capital as bigint; full = has; poolHas(has < 2n * U ? has : 2n * U); return true;
  };
  const move = (up: boolean, steps: number) => { for (let i = 0; i < steps; i++) { price = up ? (price * 1006n) / 1000n : (price * 994n) / 1000n; tick(3n); } };
  // ---- a life
  const life: Record<string, () => unknown> = {
    open: async () => { if (size() || !feed || status() !== 0 || forced) return "-"; const free = book().capital, buys = R.chance(0.5); return `${buys ? "long" : "short"} ${await orders(buys, (free * BigInt(20 + R.int(180)) * U) / (100n * price))}`; },
    part: async () => { const l = leg(); if (!l?.rawBasis || !feed || status() !== 0) return "-"; return orders(l.sideName === "short", l.rawBasis / BigInt(2 + R.int(3)), true); },
    all: async () => { const l = leg(); if (!l?.rawBasis || !feed || status() !== 0) return "-"; return orders(l.sideName === "short", po.ALL, true); },
    up: () => move(true, 1 + R.int(20)), down: () => move(false, 1 + R.int(20)), rest: () => { for (let i = R.int(40); i > 0; i--) tick(); },
    ask: async () => { const v = await seat(); if ((v.asked && !(v.forced && v.askQty === 0n)) || !size() || status() !== 0) return "-"; return w.send([po.askClose(pool, { seat: v.address, signer: me, qty: po.ALL })], [wallet]).ok; },
    // the pool itself asks for the close of a winner, after it lost a lot
    force: async () => { const v = await seat(); if (v.forced || !size() || kind !== "user" || status() !== 0) return "-"; const b = w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); w.setData(pool.cfg, pool.program, b); tick(); const r = w.send([po.closeWinner(pool, { seat: v.address, portfolio: account.publicKey })]); forced ||= r.ok; return r.ok; },
    against,
    // somebody owes more than they have, and nobody has closed them yet: the person themselves, or the one on the other side
    broke: () => {
      const who = [theirs.publicKey, account.publicKey].filter((k) => w.exists(k) && legOf(w.portfolio(k), x.market)?.rawBasis), k = R.pick(who); if (!k || !feed || status() !== 0) return "-";
      const l = legOf(w.portfolio(k), x.market)!, d = w.data(k), owes = () => { const m = simulateRefresh(w.portfolio(k), new Map([[x.market.toBase58(), market()]]), w.slot); return !m.ok && m.code === 107; }; d.writeBigUInt64LE(0n, 104); w.setData(k, core, d);
      for (let i = 0; i < 60 && !owes(); i++) { const at = market().markPrice; price = l.sideName === "short" ? (at * 1008n) / 1000n : (at * 992n) / 1000n; tick(30n); }
      return !owes() ? "-" : k.equals(account.publicKey) ? true : "the other one";
    },
    // the closing of a broke account has taken all contracts of both sides
    cut: () => { if (!size() || status() !== 0) return "-"; const d = w.data(x.market); for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); w.setData(x.market, core, d); tick(); return true; },
    dead: () => { feed = false; w.warp(BigInt(R.pick([50, 5_000, 220_000]))); },
    wind: () => { if (status() !== 0) return "-"; feed = false; w.warp(market().maxStaleness + 10n); return w.send([startWindDown(core, { market: x.market })]).ok; },
    // everybody is out and the market's account is closed: only the seat is left
    gone: () => {
      if (status() !== 2) return "-"; sweep(); if (w.send([closeMarket(core, { market: x.market, rentTo: x.creator.publicKey })]).ok) return true;
      // money of the pool still lies in it, so Core keeps the account. Without a position left in it, what a person holds does not depend on it: taken away by the test itself
      if ([pool.lpPortfolio as PublicKey, account.publicKey].some((k) => legOf(w.portfolio(k), x.market))) return false;
      (w as Any).svm.setAccount({ address: x.market.toBase58(), programAddress: PublicKey.default.toBase58(), data: Buffer.alloc(0), executable: false, lamports: 0n, space: 0n }); return true;
    },
    resolve: () => { if (status() === 0) return "-"; sweep(); return w.send([resolveMarket(core, { market: x.market })]).ok; },
  };
  /** somebody else, who looks after the market: the keeper of a live one, or whoever wants his own money out of one that has ended */
  function sweep() { for (const k of [pool.lpPortfolio as PublicKey, account.publicKey]) { const l = legOf(w.portfolio(k), x.market); if (l) w.send([po.fresh(pool, k), ...(l.rawBasis > 0n ? [clearDeadLeg(core, { market: x.market, portfolio: k })] : [])]); } }
  const others = async () => {
    const v = await po.readSeat(conn, pool, me); if (!v) return;
    if (full !== null && R.chance(0.3)) { poolHas((w.portfolio(pool.lpPortfolio).capital as bigint) + full); full = 0n; log.push("the pool has money again"); }
    if (status() === 0 && w.send([liquidatePortfolio(core, { dex: pool.dex, portfolio: account.publicKey, markets: [x.market] })]).ok) log.push("liquidated by somebody");
    // whoever keeps the price young also closes who owes more than they have: until then their loss is not booked and nobody's gain is paid. The page leaves that to the keeper while the market trades (views/broke.ts)
    if (status() === 0 && feed && w.exists(theirs.publicKey) && legOf(w.portfolio(theirs.publicKey), x.market) && w.send([liquidatePortfolio(core, { dex: pool.dex, portfolio: theirs.publicKey, markets: [x.market] })]).ok) log.push("the other one liquidated");
    // a stranger who marks the seat for the pool again and again: the owner's own wish has to survive it (council rw-closed-1225-r1, N1)
    if (foe && kind === "user" && status() === 0) { const b = w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); w.setData(pool.cfg, pool.program, b); if (w.send([po.closeWinner(pool, { seat: v.address, portfolio: account.publicKey })]).ok) log.push("marked by a stranger"); }
    if (!helper) return;
    if (status() === 0 && v.asked && feed) w.send([po.fresh(pool, account.publicKey), po.fresh(pool, pool.lpPortfolio), po.settleClose(pool, { seat: v.address, portfolio: account.publicKey, relayCfg: x.relayCfg, price: x.source })]);
    if (status() === 1) { sweep(); w.send([resolveMarket(core, { market: x.market })]); }
  };
  const names = Object.keys(life), plans = [["open", "up"], ["open", "down"], ["open", "rest"], ["open", "ask"], ["open", "force"], ["open", "cut"], ["open", "up", "wind"], ["open", "down", "dead"], ["open", "up", "all"], ["rest"], ["open", "up", "all", "wind", "resolve", "gone"], ["rest", "wind", "resolve", "gone"], ["open", "down", "all", "wind", "resolve", "gone"], ["open", "ask", "dead"], ["open", "dead"], ["open", "broke", "wind"], ["open", "broke", "dead"], ["open", "against", "broke", "wind"], ["open", "broke"], ["open", "up", "ask", "dead"], ["open", "force", "dead"], ["open", "part", "dead"], ["open", "against", "ask"], ["open", "against", "ask"], ["open", "against", "force"], ["open", "force", "ask"], ["open", "ask", "force"]];
  for (const n of [...R.pick(plans), ...Array.from({ length: R.int(6) }, () => R.pick(names))]) log.push(`${n}: ${(await life[n]!()) ?? "ok"}`);
  // ---- out, by what the page offers and by nothing else
  // some people know only the market's page, where it is a listed one, some only the list of the portfolio, some use both
  const via = R.pick(["page", "list", "both"]), end = w.slot + 500_000n;
  log.push(`by ${via}`); const used = new Set<string>(), refused: string[] = []; let gone = false, worth = 0n;
  const met = new Set<string>(log.flatMap((l) => { const [n, v] = l.split(": "); return (v === "true" && n !== "open") || n === "dead" ? [n!] : []; }));
  const before = { status: status(), open: size() > 0n, asked: (await seat()).asked };
  for (let i = 0; !gone && i < 400 && w.slot < end; i++) {
    invalidateReads(); let steps: Step[], wait: string | null, endIn: bigint | undefined;
    const here = w.exists(x.market) && (via === "both" ? R.chance(0.5) : via === "page");
    if (here) { const v = (await readSeatView(ctx, pool, me))!; worth = v.account.equity; if (nothingLeft(v.account.positions[0])) met.add("nothing left of it"); ({ steps, wait, endIn } = waysHere(v, { address: x.market, coreState: market(), official: kind === "verified" }, null)); }
    else { const { left, unread } = await readLeft(ctx, me, new Set()); if (unread) throw new Error(`${log.join(" | ")}: could not be read`); worth = left[0]!.worth; ({ steps, wait } = left[0]!); }
    if (wait === "gain") met.add("a gain not paid yet"); if (wait === "ask") met.add("a close asked, nothing to close");
    // mostly the first button, sometimes another one
    const step = !steps.length ? null : steps.includes("end") && R.chance(0.5) ? "end" : R.chance(0.8) ? steps[0]! : R.pick(steps);
    if (step) {
      used.add(step); let why: string | null = null; const had = await readSeatView(ctx, pool, me).then((v) => (v ? heldOf(v) : 0n), () => undefined);
      const programs: string[] = []; net.send = deliver(w, [wallet], (code) => programs.push(`REFUSED ${code}`));
      try {
        await runPlan({ ctx, wallet: walletOf(me), sleep: async () => {} }, step, () => planOf[step]({ ctx, pool, wallet: me }));
        if (step === "finish") { const now = await seatAfter(ctx, pool, me, ""), x = closeSaid(had, now); if (now.held !== 0n) why = x.text === PART_CLOSED ? "a part, the rest asked" : x.text === PART_ONLY ? "a part only" : now.asked ? "not filled, still asked" : "not filled"; }
      } catch (e) { why = programs.length ? `${programs.at(-1)}` : whyNot(e); }
      log.push(`${here ? "page" : "list"} ${step}${why ? `: ${why}` : ""}`); if (why) refused.push(`${step}: ${why}`);
      gone = !w.exists(po.deriveSeat(pool.program, pool.cfg, me)[0]);
      if (!why) continue; // the next press at once, as an impatient person would
    } else log.push(`wait ${wait}`);
    if (endIn) met.add("listed, no price: told when it can be ended");
    if (endIn && R.chance(0.3)) w.warp(endIn); // waits as long as the page says
    else if (!feed || status() !== 0) { w.warp(BigInt(R.pick([5, 40, 200]))); } else for (let i = 1 + R.int(6); i > 0; i--) tick();
    if (R.chance(0.5)) await others();
  }
  return { seed, kind, gone, worth, before, met: [...met], used: [...used], refused, log, left: gone ? 0n : book().capital };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe.skipIf(!SDK)("everybody gets out by what the page offers", () => {
  const say = (t: string) => { process.stderr.write(`${t}\n`); };
  it(`${WALKS} random seats, from seed ${SEED}`, async () => {
    const bad: string[] = [], count: Record<string, number> = {}, add = (k: string) => { count[k] = (count[k] ?? 0) + 1; };
    for (let i = 0; i < WALKS; i++) {
      const r = await walk(SEED + i).catch((e: Error) => ({ error: `seed ${SEED + i}: ${e.message.slice(0, 300)} ${(e.stack ?? "").split("\n").filter((l) => /way-out-walk|test\/e2e/.test(l)).join(" ").slice(0, 500)}` }));
      if ("error" in r) { bad.push(r.error); continue; }
      // known, and nobody's money: Core takes a broke position that has nothing left to trade out of a market that trades on only at a young price, so without one the empty account stays (its rent)
      const rent = !r.gone && r.worth <= 0n && r.left === 0n && r.before.status === 0 && r.met.includes("broke") && r.met.includes("cut"); add(r.gone ? "out" : rent ? "only the rent left behind" : "STUCK"); add(`status ${r.before.status}`); if (r.before.open) add("with a position"); if (r.before.asked) add(r.before.open ? "a close asked" : "asked and flat"); r.met.forEach((m) => add(`met ${m}`));
      r.used.forEach((u) => add(`step ${u}`)); r.refused.forEach((u) => add(`said ${u.slice(0, 110)}`));
      const line = `${r.gone ? "out" : `STUCK, left ${r.left}, worth ${r.worth}`}: ${r.log.join(" | ")}`; say(line); if (!r.gone && !rent) bad.push(line);
      // a button that is offered is not one that the program refuses. Only a Pyth price can be the wrong one: the program takes the first after 12 s and no other. And there the pool can be owed a gain that nobody has paid in yet (108: "try again in a moment", and it goes). And a pool without money takes over nothing (107)
      const no = r.refused.filter((u) => /REFUSED/.test(u) && !(r.kind === "verified" && /^finish: REFUSED (1052|108)/.test(u)) && !(r.met.includes("against") && /^finish: REFUSED 107/.test(u))); if (no.length) bad.push(`${no[0]} in ${line}`);
    }
    say(Object.entries(count).sort().map(([k, n]) => `${String(n).padStart(5)}  ${k}`).join("\n"));
    expect(bad.map((b) => b.slice(0, 1_200)).slice(0, 12)).toEqual([]);
  }, 3_600_000);
});
