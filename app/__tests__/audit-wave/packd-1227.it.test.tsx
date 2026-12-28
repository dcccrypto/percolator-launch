// @vitest-environment node
/** Council D of 27 Dec, 1 and 2: what the order box offers it also takes, and the programs fill it; where it offers nothing, they fill nothing either. Rendered box, REAL programs. After an opening the program asks
 *  the signed limit of BOTH sides, whole, the pool's part with them (PoolOrders `capGate`); the margin rate counts from the pool's own room (RiskController `pfgReq`), the crowd fee from the smaller of the two. */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: null as bigint | null }));
await vi.hoisted(async () => { const { Window } = await import("happy-dom"), win = new Window({ url: "http://localhost/" }) as any, g = globalThis as any; for (const k of ["document", "HTMLElement", "HTMLInputElement", "HTMLIFrameElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "getComputedStyle", "localStorage", "sessionStorage", "DocumentFragment", "SVGElement", "Text", "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "location"]) if (win[k] !== undefined) Object.defineProperty(g, k, { value: typeof win[k] === "function" && /^[a-z]/.test(k) ? win[k].bind(win) : win[k], configurable: true, writable: true }); Object.defineProperty(g, "window", { value: win, configurable: true, writable: true }); g.IS_REACT_ACT_ENVIRONMENT = true; });
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { useSeatOrder } from "@/components/lean/addons/seat-ticket/order";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { SDK, U } from "../engine/addons/real-world";
import { abs, world } from "./lives-kit";
/* eslint-disable */
type W = Awaited<ReturnType<typeof world>>; type T = Awaited<ReturnType<W["trader"]>>;
afterEach(() => { cleanup(); __forgetTypedForTest(); vi.restoreAllMocks(); });
/** what the box says to `type` dollars (then to its own offer), what the programs say to the order it would send, and, when it sends none, to the smallest one with all that money behind it */
async function ask(s: W, t: T, buys: boolean, type: string, cap: bigint, lever = 1) {
  const v = await t.view(), held = v ? heldOf(v) : 0n, k = s.w.market(s.x.market), L = { ...(await t.limits()), capUsd: cap } as any, S = s.desk.price, adds = held === 0n || held > 0n === buys;
  const item = { address: s.x.market, label: "T", asset: "T", unitExp: 0, markPrice: k.markPrice, limitsInput: L, limits: limitsView(L), coreState: k, margins: { imBps: k.imBps, mmBps: k.mmBps, tradeFeeBps: k.tradeFeeBps }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } } as never;
  const d = { view: v, readError: null, lane: { alive: 3, away: false, slot: s.w.slot, prices: [S, S, S], capUsd: cap, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true } as never;
  acc.wallet = t.me; acc.tokenBalance = t.has(); const h = renderHook(() => useSeatOrder({ it: item, d, buys })), now = () => h.result.current;
  if (adds) act(() => { now().moneyBox.type(type); now().setLever(lever); }); else act(() => now().typeSize(type));
  const stop1 = now().stop, offer = now().moneyBox.less, room = now().room; if (offer) act(() => now().moneyBox.type((Number(offer) / 1e6).toFixed(2)));
  const { canSend, stop, q, paying, max, why } = now(); cleanup(); __forgetTypedForTest();
  const pay = canSend ? paying : adds ? BigInt(Math.round(Number(type) * 1e6)) : 0n; if (pay > 0n) await t.go(planEnter({ ...t.base, amount: pay } as any));
  const least = (5_050_000n * U) / S + 1n + (adds ? 0n : abs(held)), r = canSend ? await t.order(q!, buys) : await t.order(least, buys);
  return { room, offer, stop1, stop, max, sends: canSend, fills: r.ok, code: r.code ?? 0, q, why };
}
const scene = async (cap: bigint, pool = 10_000n) => { const s = await world(100n * U, pool * U); s.desk.capUsd = cap; return s; };
/** opens for about `usd` dollars on a side, with a lot of money behind it */
const fill = async (s: W, buys: boolean, usd: bigint) => { const t = await s.trader(); await t.put(3n * usd); expect(await t.order((usd * U) / s.mark(), buys)).toMatchObject({ ok: true }); return t; };
const up = (s: W, bps: number) => { const m = s.mark(); return bps ? s.walk((m * BigInt(10_000 + bps)) / 10_000n) : m; };

const CAP = 200n * U;
for (const buys of [true, false]) {
  it.skipIf(!SDK).each([60, 300, 900])(`others filled the other side to $199 and the price rose %i bps: ${buys ? "long" : "short"} is full, the box says so and offers nothing, the programs fill nothing`, async (move) => {
    const s = await scene(CAP), b = await s.trader(); await b.put(U); await fill(s, !buys, 199n * U); up(s, move);
    const r = await ask(s, b, buys, "1000", CAP); expect(r).toMatchObject({ room: 0n, offer: null, sends: false, fills: false, code: 1051 }); expect(r.stop).toMatch(/^This side of the market is full right now\. More room opens as others close\. The limit follows/);
  }, 90_000);
  it.skipIf(!SDK).each([[199n, 30], [185n, 60], [199n, -300]] as const)(`others hold $%i on the other side, the price moved %i bps: ${buys ? "long" : "short"} takes what is offered`, async (usd, move) => {
    const s = await scene(CAP), b = await s.trader(); await b.put(U); await fill(s, !buys, usd * U); up(s, move);
    const r = await ask(s, b, buys, "1000", CAP); expect(r).toMatchObject({ stop: null, sends: true, fills: true }); expect(r.offer).toBeGreaterThan(150n * U); expect(r.room).toBeGreaterThan(150n * U);
  }, 90_000);
}
it.skipIf(!SDK).each([[812n, 0], [420n, -600], [416n, -1200]] as const)("$%i behind a long of $800 on a side for $900, the price moved %i bps: what is offered to add is taken, and it fills the side", async (money, move) => {
  const s = await scene(900n * U, 20_000n), a = await s.trader(); await a.put(money * U); expect(await a.order(8n * U, true)).toMatchObject({ ok: true }); up(s, move);
  const r = await ask(s, a, true, "800", 900n * U); expect(r).toMatchObject({ stop: null, sends: true, fills: true }); expect(r.offer).not.toBeNull();
  expect(((s.w.market(s.x.market) as any).oiLong * s.mark()) / U).toBeGreaterThan(880n * U);
}, 90_000);

it.skipIf(!SDK).each([true, false])("others have left 4.9 to 5.6 dollars of the 200: what is offered is an order the box takes and the programs fill, or nothing is offered (long: %s)", async (buys) => {
  const off: string[] = []; let offers = 0;
  for (const left of [490n, 501n, 505n, 508n, 512n, 520n, 540n, 560n]) {
    const s = await scene(CAP), b = await s.trader(); await b.put(U); await fill(s, buys, CAP - left * 10_000n); const r = await ask(s, b, buys, "1000", CAP); if (r.offer) offers++;
    if (r.sends !== r.fills || (r.offer && !r.sends) || (!r.offer && !r.stop)) off.push(`$${Number(left) / 100}: offer ${r.offer} stop "${r.stop}" sends ${r.sends} fills ${r.fills} ${r.code}`);
  }
  expect(off).toEqual([]); expect(offers).toBeGreaterThan(2);
}, 90_000);

/** the limit that Core keeps for a side, fixed at launch: written before anybody trades */
const setMax = (s: W, v: bigint) => { const a = s.w.svm.getAccount(s.x.market.toBase58()), b = Buffer.from(a.data), old = s.w.market(s.x.market).maxOi; let at = 0; while (b.readBigUInt64LE(at) !== old) at += 8; b.writeBigUInt64LE(v, at); s.w.svm.setAccount({ address: a.address, programAddress: a.programAddress, data: b, executable: false, lamports: a.lamports, space: BigInt(b.length) }); };
it.skipIf(!SDK).each([true, false])("the market's own limit of 600 dollars a side, others hold all of it on one side: the other side takes the pool's part, theirs is full (long: %s)", async (buys) => {
  const big = 100_000n * U, one = async (side: boolean) => { const s = await scene(big, 20_000n); setMax(s, 6n * U); const t = await s.trader(); await t.put(U); await fill(s, !buys, 600n * U); return ask(s, t, side, "300", big); };
  const free = await one(buys); expect(free).toMatchObject({ room: 600n * U, stop: null, sends: true, fills: true });
  const full = await one(!buys); expect(full).toMatchObject({ room: 0n, offer: null, sends: false, fills: false, code: 114 }); expect(full.stop).toBe("This side of the market is full right now. More room opens only when others close.");
}, 90_000);
it.skipIf(!SDK).each([[197n, "150"], [196n, "40"], [199n, "8"]] as const)("others hold %i of the 200 dollars, %s typed: no room for the smallest order is a full side, not too little money", async (usd, type) => {
  const s = await scene(CAP), t = await s.trader(); await t.put(U); await fill(s, true, usd * U); const r = await ask(s, t, true, type, CAP); expect(r).toMatchObject({ offer: null, sends: false, fills: false, code: 1051, why: "No room right now" }); expect(r.stop).toMatch(/^This side of the market is full right now\. More room opens as others close\. The limit follows/);
}, 90_000);

const FAR = "Too much to turn round now. Try a smaller amount, or close first.", NONE = "You cannot turn round now. Close first.";
/** a position that is turned round, first with far too much, in dollars or in tokens: what is said; then with `more` dollars beyond what is held: what the box and the programs say to that, or, where the box refuses, the programs to 3 % more of it */
async function turned(s: W, t: T, cap: bigint, tokens: boolean, o: { /** the servers' price beside the market's own, in bps */ off?: number; feeless?: boolean; more?: number } = {}) {
  if (o.off !== undefined) s.desk.price = (s.mark() * BigInt(10_000 + o.off)) / 10_000n;
  const v = (await t.view())!, held = heldOf(v), buys = held < 0n, k = s.w.market(s.x.market), L = { ...(await t.limits()), capUsd: cap } as any, S = s.desk.price;
  const item = { address: s.x.market, label: "T", asset: "T", unitExp: 0, markPrice: k.markPrice, limitsInput: L, limits: limitsView(L), coreState: k, margins: o.feeless ? null : { imBps: k.imBps, mmBps: k.mmBps, tradeFeeBps: k.tradeFeeBps }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } } as never;
  const d = { view: v, readError: null, lane: { alive: 3, away: false, slot: s.w.slot, prices: [S, S, S], capUsd: cap, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true } as never;
  acc.wallet = t.me; acc.tokenBalance = t.has(); const h = renderHook(() => useSeatOrder({ it: item, d, buys })), now = () => h.result.current;
  if (tokens) act(() => now().swap()); act(() => now().typeSize("90000")); const said = now().stop ?? "", why = now().why, sent0 = now().canSend, more = (BigInt(Math.round((o.more ?? 5.06) * 1e6)) * U) / now().base + 1n, want = abs(held) + more;
  act(() => now().typeSize(tokens ? (Number(want) / 1e6).toFixed(6) : (Math.ceil(Number((want * now().base) / U) / 1e4) / 100).toFixed(2))); const { canSend, stop, q, inUsd, press } = now(); cleanup(); __forgetTypedForTest();
  const r = canSend ? await t.order(q!, buys) : null, beyond = canSend ? null : await t.order(abs(held) + (more * 103n) / 100n, buys);
  return { said, why, sent0, inUsd, stop, sends: canSend, flips: !!q && q > abs(held) && /^Flip to/.test(press), fills: r?.ok ?? false, /** the box refuses, and the programs would take it */ missed: beyond?.ok ?? false, code: r?.code ?? beyond?.code ?? 0, q };
}
// council D of 27 Dec, rounds 7 and 8, 1 to 3: a figure stood there that the programs did not take. None is named now. Pool, what others hold on the side that opens, the own position and its leverage, the signed limit
it.skipIf(!SDK).each([[1_000n, 140, 25, 1.7, 100_000n], [2_500n, 0, 100, 1.2, 100_000n], [20_000n, 0, 150, 1, 200n], [20_000n, 0, 190, 1, 200n], [20_000n, 120, 60, 1, 200n]] as const)("a position turned round, pool %i, others %i, own %i dollars at %dx, limit %i: with far too much no figure is named, with a little the programs turn it round", async (pool, others, own, lev, capUsd) => {
  for (const [long, tokens] of [[false, false], [true, true], [true, false], [false, true]] as const) {
    const cap = capUsd * U, s = await scene(cap, pool), t = await s.trader(); await t.put(BigInt(Math.floor((own / lev + 1.5) * 1e6))); expect(await t.order((BigInt(own) * U * U) / s.mark(), long)).toMatchObject({ ok: true }); if (others) await fill(s, !long, BigInt(others) * U);
    expect(await turned(s, t, cap, tokens), `long ${long} tokens ${tokens}`).toMatchObject({ said: FAR, why: "Too large right now", sent0: false, inUsd: !tokens, stop: null, sends: true, flips: true, fills: true });
  }
}, 180_000);
it.skipIf(!SDK).each([[199n, 300, NONE], [197n, 0, FAR]] as const)("a position turned round, others hold %i of the other side's 200, the price up %i bps: no room for the smallest order there, nothing opens, and a smaller amount is advised only where a dollar or more would go", async (usd, move, said) => {
  const s = await scene(CAP), t = await s.trader(); await t.put(80n * U); expect(await t.order((60n * U * U) / s.mark(), false)).toMatchObject({ ok: true }); await fill(s, true, usd * U); up(s, move); expect(await turned(s, t, CAP, false)).toMatchObject({ said, sent0: false, stop: said, sends: false, missed: false });
}, 60_000);
/** a position of `own` dollars with `money` behind it, on a side for 500 */
const position = async (own: bigint, money: bigint, long: boolean) => { const s = await scene(500n * U, 20_000n), t = await s.trader(); await t.put(money * U); expect(await t.order((own * U * U) / s.mark(), long)).toMatchObject({ ok: true }); return { s, t }; };
it.skipIf(!SDK).each([[true, -150], [true, -300], [false, 150], [false, 300]] as const)("a position turned round (long: %s) while the servers' price is %i bps from the market's own: nothing opens then, and the wait is said, for far too much and for a little; when the two meet it is turned round", async (long, off) => {
  for (const tokens of [false, true]) {
    const { s, t } = await position(60n, 61n, long), r = await turned(s, t, 500n * U, tokens, { off }); expect(r).toMatchObject({ sent0: false, sends: false, missed: false, why: "Waiting for the price" }); for (const x of [r.said, r.stop]) expect(x).toMatch(/^This market's price is still catching up/);
    expect(await turned(s, t, 500n * U, tokens, { off: 0 })).toMatchObject({ said: FAR, stop: null, sends: true, flips: true, fills: true });
  }
}, 120_000);
it.skipIf(!SDK)("a position whose loss has taken all its money, turned round: far too much and a little are refused with the same words, never with a dead button alone", async () => {
  const { s, t } = await position(60n, 32n, true); for (let to = 60n; to >= 30n; to -= 3n) { s.walk(to * U); if ((await t.view())!.account.equity <= 0n) break; } expect((await t.view())!.account.equity).toBeLessThanOrEqual(0n);
  for (const tokens of [false, true]) expect(await turned(s, t, 500n * U, tokens)).toMatchObject({ said: "You cannot turn round now.", sent0: false, stop: "You cannot turn round now.", sends: false, missed: false, why: "Not possible right now" });
  // Core takes no close of an account that owes more than it has: a liquidation ends it (limits.md)
  expect(await ask(s, t, false, "10", 500n * U)).toMatchObject({ stop: null, sends: true, fills: false, code: 107 });
}, 90_000);
it.skipIf(!SDK)("a position turned round while the market's fee is not read yet: that is what is said", async () => {
  const { s, t } = await position(60n, 61n, true); expect(await turned(s, t, 500n * U, false, { feeless: true })).toMatchObject({ said: "Loading this market's fee, wait a few seconds.", sent0: false, sends: false });
}, 60_000);

// ---- by dice
const rnd = (seed: number) => { let x = seed * 2654435761 >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; };
const SEEDS = Number(process.env.DICE ?? 24), FROM = Number(process.env.DICE_FROM ?? 1);
it.skipIf(!SDK)(`${SEEDS} markets by dice, both sides filled anyhow, the price anywhere: the box and the programs agree on every press`, async () => {
  const bad: string[] = [], seen = { offers: 0, sends: 0, full: 0, adds: 0, turns: 0 };
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const r = rnd(seed), pick = <X,>(a: readonly X[]) => a[Math.floor(r() * a.length)]!, cap = pick([200n, 500n, 900n]) * U, s = await scene(cap, pick([5_000n, 10_000n, 20_000n])), t = await s.trader(), part = (f: number) => (cap * BigInt(Math.floor(f * 1000))) / 1000n;
    const mine = pick(["none", "none", "same", "same", "other"]), buys = r() < 0.5, one = r() < 0.5, a = pick([0, 0.3, 0.6, 0.9, 0.995]), b = pick([0, 0, 0.4, 0.8]), own = 0.1 + 0.8 * r(), lev = 1 + 2 * r(); let step = "";
    try {
      await t.put(mine === "none" ? U : (part(own) * 100n) / BigInt(Math.round(lev * 100)) + 2n * U);
      if (mine !== "none") { const o = await t.order((part(own) * U) / s.mark(), mine === "same" ? buys : !buys); step += o.ok ? "own " : `own no ${o.code} `; }
      for (const [side, f] of [[one, a], [!one, b]] as const) { const usd = part(f); if (usd < 6n * U) continue; const x = await s.trader(); await x.put(3n * usd); const o = await x.order((usd * U) / s.mark(), side); step += `${side ? "L" : "S"}${f}${o.ok ? "" : " no"} `; }
      up(s, pick([-900, -300, -60, 0, 0, 40, 60, 300, 900]));
      const v = await t.view(); if (!v || v.account.equity <= 0n) continue; const held = heldOf(v), adds = held === 0n || held > 0n === buys;
      const type = adds ? pick(["12", "60", "150", "400", "1500"]) : String(Number((abs(held) * s.mark()) / U) / 1e6 + pick([20, 80, 300])), x = await ask(s, t, buys, Number(type).toFixed(2), cap, pick([1, 1, 1.5, 2, 5]));
      if (x.offer) seen.offers++; if (x.sends) seen.sends++; else seen.full++; if (held !== 0n) { if (adds) seen.adds++; else seen.turns++; }
      const at = `seed ${seed} ${mine} ${buys ? "long" : "short"} cap ${cap / U} [${step}] typed ${type}: offer ${x.offer} stop "${x.stop}" q ${x.q}`;
      if (x.sends && !x.fills) bad.push(`${at} SENT AND REFUSED ${x.code}`);
      if (x.offer && !x.sends) bad.push(`${at} OFFER NOT TAKEN`);
      if (!x.sends && x.fills && /full|No room|only take/.test(x.stop ?? "")) bad.push(`${at} SAID FULL, FILLS`);
      if (!x.sends && x.fills && adds) bad.push(`${at} DEAD BOX, FILLS`);
    } catch (e) { bad.push(`seed ${seed} [${step}] threw ${(e as Error).message}`); }
  }
  process.env.DICE && console.log(JSON.stringify(seen)); expect(bad).toEqual([]); if (SEEDS >= 24) { expect(seen.offers).toBeGreaterThan(2); expect(seen.adds).toBeGreaterThan(2); expect(seen.turns).toBeGreaterThan(1); expect(seen.full).toBeGreaterThan(2); }
}, 600_000);
const TURNS = Number(process.env.TURNS ?? 12);
it.skipIf(!SDK)(`${TURNS} positions turned round by dice, long and short, small and large money, any limit, both sides filled anyhow: no figure is named for far too much and nothing is sent; what the box takes the programs fill, and what it refuses they refuse too`, async () => {
  const bad: string[] = [], seen = { sends: 0, stops: 0, small: 0, long: 0, tokens: 0, limit: 0, pool: 0, core: 0, apart: 0 };
  for (let seed = FROM; seed < FROM + TURNS; seed++) {
    const r = rnd(seed + 50_000), pick = <X,>(a: readonly X[]) => a[Math.floor(r() * a.length)]!; let step = "";
    try {
      const what = pick(["limit", "pool", "core"] as const), pool = what === "pool" ? pick([1_000n, 2_500n]) : 20_000n, side = what === "pool" ? pool : pick([200n, 500n, 900n]), cap = (what === "limit" ? side : 100_000n) * U, s = await scene(cap, pool), units = (usd: number) => (BigInt(Math.floor(usd * 1e6)) * U) / s.mark();
      if (what === "core") setMax(s, units(Number(side)));
      const long = r() < 0.5, tokens = r() < 0.5, own = Math.max(6, Math.min(Number(side), 900) * (0.05 + 0.8 * r()) * (what === "pool" ? 0.4 : 1)), lev = pick([0.2, 1, 1.4, 2]), t = await s.trader(); await t.put(BigInt(Math.floor((own / lev + 1.5) * 1e6)));
      const o = await t.order(units(own), long); if (!o.ok) { step = `own no ${o.code}`; continue; }
      for (const [b, f] of [[true, pick([0, 0, 0.3, 0.7, 0.995])], [false, pick([0, 0, 0.3, 0.7, 0.995])]] as const) { const usd = Number(side) * f; if (usd < 6) continue; const x = await s.trader(); await x.put(BigInt(Math.floor(3e6 * usd))); const y = await x.order(units(usd), b); step += `${b ? "L" : "S"}${f}${y.ok ? "" : " no"} `; }
      up(s, pick([0, 0, 40, -40, 300, -300]));
      const v = await t.view(); if (!v || v.account.equity <= 0n || heldOf(v) === 0n) continue; const off = pick([0, 0, 0, 0, 50, -50, 150, -150, 300]), small = r() < 0.4, more = small ? 5.06 : Math.max(5.06, Number(side) * r() * 1.2), x = await turned(s, t, cap, tokens, { off, more }); if (small) seen.small++; if (Math.abs(off) > 100) seen.apart++; seen[what]++; if (long) seen.long++; if (tokens) seen.tokens++; if (x.sends) seen.sends++; else seen.stops++;
      const at = `seed ${seed} ${what} ${side} pool ${pool} own ${own.toFixed(0)} at ${lev} long ${long} tokens ${tokens} more ${more.toFixed(2)} off ${off} [${step}]: "${x.said}" then "${x.stop}" q ${x.q}`;
      if (x.sent0) bad.push(`${at} TOOK 90,000`); if (!x.said || /\d|undefined|null/.test(x.said)) bad.push(`${at} A FIGURE OR NOTHING IS SAID`); if (x.sends && (!x.fills || !x.flips)) bad.push(`${at} SENT, flips ${x.flips} fills ${x.fills} ${x.code}`); if (!x.sends && (x.missed || !x.stop)) bad.push(`${at} REFUSED, the programs take it, or without a word`);
    } catch (e) { bad.push(`seed ${seed} [${step}] threw ${(e as Error).message}`); }
  }
  process.env.TURNS && console.log(JSON.stringify(seen)); expect(bad).toEqual([]); if (TURNS >= 12) { expect(seen.sends).toBeGreaterThan(2); expect(seen.stops).toBeGreaterThan(2); }
}, 900_000);
