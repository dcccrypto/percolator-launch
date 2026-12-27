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
