// @vitest-environment node
/**
 * Lives of five traders by dice on the REAL programs, made by a reviewer of pack C (27 Dec, round 4): open, add, a part, turned round, closed; after every step what the page said stands against what the
 * programs did. It found that a close can pay a gain itself that the page called "paid once others have settled": the servers bring both accounts up to date in front of a fill, and after-fill.ts did
 * not. Other lives: LIVES_SEEDS=4,5,6. Run with scripts/real.sh.
 */
/* eslint-disable */
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { afterEach, expect, it, vi } from "vitest";
import { companions, fundingCfg, simulateRefresh } from "@percolator/lean";
import { afterFill, owedAfter } from "@/lib/engine/addons/seat/after-fill";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { countedOf, freeOf, owedOf } from "@/lib/engine/addons/seat/free";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import { largestOpen, largestPart, opening, partOpening } from "@/lib/engine/addons/seat/leverage";
import { basePrice } from "@/lib/engine/addons/seat/servers";
import { closeLine } from "@/lib/engine/addons/seat/read";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { pricedInput } from "@/lib/engine/addons/seat/cost";
import { afterOrder } from "@/lib/engine/after-order";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { U } from "../engine/addons/real-world";
import { world, abs, po } from "./lives-kit";
const f = (v: bigint | null | undefined) => (v == null ? "-" : (Number(v) / 1e6).toFixed(4));
const rnd = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
afterEach(() => { vi.restoreAllMocks(); });
const SEEDS = (process.env.LIVES_SEEDS ?? "101,303,404").split(",").map(Number);
const POOLS = [[1_500n, false], [20_000n, true], [6_000n, true]] as const;
it.skipIf(!process.env.LEAN_SDK).each(SEEDS.flatMap((s, i) => [[s, POOLS[i % 3]![0], POOLS[i % 3]![1]] as const]))("lives, seed %s, pool %s, funding %s", async (seed, money, funding) => {
  const { LaunchWorld } = await import(/* @vite-ignore */ `${process.env.LEAN_SDK}/test/e2e/launch-world.ts`), orig = (LaunchWorld.prototype as any).launch;
  if (funding) (LaunchWorld.prototype as any).launch = function (k: any, s: any, id: any, terms: any, r: any) { return orig.call(this, k, s, id, { ...terms, fundingCfg: FUNDING_CFG }, r); };
  let s: Awaited<ReturnType<typeof world>>; try { s = await world(100n * U, money * U); } finally { (LaunchWorld.prototype as any).launch = orig; }
  const r = rnd(seed), n = { open: 0, add: 0, part: 0, flip: 0, close: 0, owedClose: 0, free: 0, refused: 0, nearLiq: 0, owedBefore: 0 }, off: string[] = [], bad = (w: string, said: any, real: any, st: string) => { const line = `OFF ${w} | said ${said} real ${real} | ${st}`; off.push(line); };
  const D = Number(process.env.LIVES_DIV ?? 12), A = []; for (let i = 0; i < 5; i++) { const t = await s.trader(); await t.put(BigInt(60 + Math.floor(r() * Number(money) / D)) * U); A.push(t); }
  const market = () => s.w.market(s.x.market);
  for (let step = 0; step < 46; step++) {
    if (r() < 0.6) { const by = Math.floor((r() - 0.5) * 1800); const to = (s.mark() * BigInt(10_000 + by)) / 10_000n; s.walk(to, 70n); if (funding && r() < 0.5) for (let k = 0; k < 3; k++) { s.w.warp(800n); s.w.post(s.x, s.mark()); s.w.crank(s.x); } s.desk.price = s.mark(); }
    const m = s.mark(), div = r() < 0.4 ? BigInt(Math.floor((r() - 0.5) * 90)) : 0n; s.desk.price = (m * (10_000n + div)) / 10_000n;
    const i = Math.floor(r() * 5), a = A[i]!, v = (await a.view())!, held = heldOf(v), size = abs(held), lim = await a.limits(), prices = [s.desk.price, s.desk.price, s.desk.price], fee = market().tradeFeeBps, cap = s.desk.capUsd as bigint, st0 = `seed ${seed} step ${step} t${i} held ${f(held)} mark ${f(m)} div ${div} eq ${f(v.account.equity)} counted ${f(countedOf(v))} owed ${f(owedOf(v))} pool ${f(lim.lpEquity)}`;
    if (owedOf(v) > 10_000n) n.owedBefore++;
    if (v.account.positions[0]?.health?.liquidatable) { n.nearLiq++; }
    // what may leave, at the page's own figure
    if (held && r() < 0.25) { const all = freeOf(v.account, lim, v.core), cents = all === null ? 0n : all - (all % 10_000n); if (cents >= 10_000n) { n.free++; const b = a.has(); try { await a.go(planLeave({ ...a.base, held, amount: cents } as any)); if (a.has() - b !== cents) bad("free", f(cents), f(a.has() - b), st0); } catch (e: any) { bad("free refused", f(cents), e.message, st0); } continue; } }
    const kind = !held ? "open" : (["add", "part", "flip", "close", "close"] as const)[Math.floor(r() * 5)]!;
    const buys = kind === "open" ? r() < 0.5 : kind === "add" ? held > 0n : held < 0n, base = basePrice(prices, m, buys), st = `${st0} ${kind} ${buys ? "buy" : "sell"}`;
    if (kind === "part" || kind === "close") {
      const cost = expectedFill({ limits: lim, prices, mark: m, capUsd: null, held, buys, qty: size, feeBps: fee })!, qty = kind === "part" ? (size * BigInt(r() < 0.5 ? 50 : 25)) / 100n : size, next = afterFill(s.ctx, v, buys, { px: cost.px, qty });
      const owed = next ? owedAfter(next) : 0n, out = next && !(owed > 0n && !next.core?.lp) ? payOut(size, next, lim) : null;
      const res = await a.order(kind === "close" ? po.ALL : qty, buys, true); if (!res.ok) { n.refused++; if (next) bad(`close refused ${res.code}`, "fills", "refused", st); continue; }
      const v1 = (await a.view())!, owedReal = kind === "close" ? v1.core!.portfolio.legs.reduce((x, l) => x + l.posPnl, 0n) : 0n;
      const most = payOut(size, v1, await a.limits()); let got = 0n; if (most && most >= 10_000n) { const b = a.has(); try { await a.go(planLeave({ ...a.base, held: heldOf(v1), ...(heldOf(v1) ? { amount: most } : {}) } as any)); got = a.has() - b; } catch (e: any) { bad("pay-out refused", f(most), e.message, st); } }
      n[kind]++; if (kind === "close" && owedReal > 0n) n.owedClose++;
      if (out === null) bad(`${kind} no figure`, "null", f(got), st); else if (got + 20_000n < out || got > out + (kind === "close" ? owed : 0n) + 20_000n) bad(`${kind} gets (owed said ${f(owed)} real ${f(owedReal)})`, f(out), f(got), st);
      if (kind === "close" && abs(owed - owedReal) > 20_000n) bad("owed said", f(owed), f(owedReal), st);
      if (kind === "close" && got) { try { await a.put(BigInt(60 + Math.floor(r() * Number(money) / 12)) * U); } catch (e: any) { console.log("put", e.message); } }
      continue;
    }
    const turns = kind === "flip" ? size : 0n, held_ = kind === "add" ? size : 0n, room = market().maxOi > 0n ? market().maxOi - (buys ? market().oiLong : market().oiShort) : undefined;
    const addMoney = kind === "add" ? BigInt(20 + Math.floor(r() * 80)) * U : 0n, bet = { limits: lim, mark: m, base, capUsd: cap, held: held_, turns, buys, feeBps: fee, ...(room !== undefined && room >= 0n ? { room } : {}) }, lever = { ...bet, money: countedOf(v) + addMoney, owed: owedOf(v) };
    const most = kind === "add" ? largestPart(lever, addMoney) : largestOpen(lever); if (most <= 0n) continue;
    const added = r() < 0.4 ? most : (most * BigInt(20 + Math.floor(r() * 75))) / 100n, qty = turns + added; if ((added * m) / U < 5n * U) continue;
    const exp = expectedFill({ limits: lim, prices, mark: m, capUsd: cap, held, buys, qty, feeBps: fee }), all = opening(lever, added, 0n), q = quoteFor(pricedInput(lim, base, cap, held), buys, qty);
    if (!exp || !all || !q) { bad("no figures", String(!!exp), String(!!all), st); continue; }
    const ao = afterOrder({ held, buys, qty, px: exp.px, mark: m, feeBps: exp.feeBps, mmBps: closeLine(market(), !!lim.book), minMm: market().minMm, imBps: market().imBps, equity: v.account.equity + addMoney, others: false } as any) as any;
    if (addMoney) { try { await a.go((await import("@/lib/engine/addons/seat/plans")).planEnter({ ...a.base, amount: addMoney } as any)); } catch (e: any) { bad("deposit", "", e.message, st); continue; } }
    const eq0 = (await a.view())!.account.equity, res = await a.order(qty, buys);
    if (!res.ok) { n.refused++; bad(`${kind} refused ${res.code}${added === most ? " at the most" : ""}`, "fills", res.code, `${st} qty ${f(qty)}`); continue; }
    n[kind]++; const v1 = (await a.view())!, now = [...prices].sort()[1]!, real = eq0 - v1.account.equity + ((buys ? m - now : now - m) * qty) / U, liq = v1.account.positions[0]?.health?.liqPrice ?? null;
    if (abs(real - exp.usd) > 20_000n) bad(`${kind} cost`, f(exp.usd), f(real), `${st} qty ${f(qty)}`);
    if (abs(v1.account.equity - all.left) > 20_000n) bad(`${kind} behind`, f(all.left), f(v1.account.equity), `${st} qty ${f(qty)}`);
    if (typeof ao.liq === "bigint" && liq !== null && abs(ao.liq - liq) > m / 1000n) bad(`${kind} liq`, f(ao.liq), f(liq), `${st} qty ${f(qty)}`);
  }
  expect(n.close + n.part + n.open).toBeGreaterThan(5); expect(off).toEqual([]);
}, 240_000);


import { capLeft } from "@/lib/engine/addons/views/limits";
/** what the box offers of a side held by the token's own limit is counted at the market's price, by the program and by the page, also while the servers stand above it */
it.skipIf(!process.env.LEAN_SDK).each([0n, 40n, 60n, 80n, 95n])("the token's limit of $200 a side, servers %i bps above the market: the largest order that is offered fills, and the page says nothing against it", async (g) => {
  const s = await world(100n * U, 10_000n * U), a = await s.trader(); s.desk.capUsd = 200n * U; await a.put(500n * U); const mark = s.mark(), now = mark + (mark * g) / 10_000n; s.desk.price = now;
  const v = (await a.view())!, k = s.w.market(s.x.market), base = basePrice([now, now, now], mark, true), l = { limits: (await a.limits())!, mark, base, capUsd: 200n * U, held: 0n, buys: true, feeBps: 10n, money: v.account.equity, room: k.maxOi - k.oiLong }, most = largestPart(l, 500n * U);
  expect(most).toBeGreaterThan(U); expect(capLeft({ ...l.limits, capUsd: 200n * U }, true)).toBeGreaterThanOrEqual(most); expect(await a.order(most, true)).toMatchObject({ ok: true });
}, 60_000);
