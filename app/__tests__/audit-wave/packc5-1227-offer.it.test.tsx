// @vitest-environment node
/** Pack A round 5, 4 and pack C round 4, 1 (27 Dec): a new market lets a side hold $200. Somebody types $1,000: the page refuses and offers the amount that fits. That amount, typed, passes the box's own stop line, and the REAL
 *  programs fill it, wherever within 100 bps of the market the servers' price stands. */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: null as bigint | null }));
await vi.hoisted(async () => { const { Window } = await import("happy-dom"), win = new Window({ url: "http://localhost/" }) as any, g = globalThis as any; for (const k of ["document", "HTMLElement", "HTMLInputElement", "HTMLIFrameElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "getComputedStyle", "localStorage", "sessionStorage", "DocumentFragment", "SVGElement", "Text", "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "location"]) if (win[k] !== undefined) Object.defineProperty(g, k, { value: typeof win[k] === "function" && /^[a-z]/.test(k) ? win[k].bind(win) : win[k], configurable: true, writable: true }); Object.defineProperty(g, "window", { value: win, configurable: true, writable: true }); g.IS_REACT_ACT_ENVIRONMENT = true; });
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
import { companions } from "@percolator/lean";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { useSeatOrder } from "@/components/lean/addons/seat-ticket/order";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { pricedInput } from "@/lib/engine/addons/seat/cost";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
/* eslint-disable @typescript-eslint/no-explicit-any */
const PRICE = 100n * U, po = companions.poolOrders; afterEach(() => { cleanup(); __forgetTypedForTest(); vi.restoreAllMocks(); });
for (const buys of [true, false]) for (const gap of [-95n, -60n, -40n, 0n, 40n, 60n, 80n, 95n]) it.skipIf(!SDK)(`${buys ? "long" : "short"}, the servers ${gap} bps off the mark: what is offered is taken`, async () => {
  const s = await realWorld("user", PRICE), { w, x, wallet, desk } = s, me = wallet.publicKey, key = Keypair.generate(), nacl = (await import("tweetnacl")).default; Object.assign(s.conn, { getBalance: async () => 0 });
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const probe = Keypair.generate(); w.fund(probe.publicKey); const pf = await sitDown({ ...s, wallet: probe } as any, U, 0n), dex = await s.ctx.lean.client.getDex(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me); w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint), createTransferInstruction(w.tokenAccount(me, 5_000n * U), ata, me, 5_000n * U)], [wallet]).must();
  w.tick(x, PRICE, 2n); const m = w.market(x.market), L = (await readLimitsInput(s.ctx, x.keys.cfg, pf)).input, S = (PRICE * (10_000n + gap)) / 10_000n, CAP = 200n * U, LC = { ...L, capUsd: CAP } as any; desk.price = S; desk.capUsd = CAP;
  const item = { address: x.market, label: "T", asset: "T", unitExp: 0, markPrice: m.markPrice, limitsInput: LC, limits: limitsView(LC), coreState: m, margins: { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } } as never, sent: any[] = [];
  const d = { view: null, readError: null, lane: { alive: 3, away: false, slot: w.slot, prices: [S, S, S], capUsd: CAP, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: async (q: object, first?: object) => { sent.push({ ...q, first }); return true; } } as never;
  acc.wallet = me; acc.tokenBalance = 5_000n * U; const h = renderHook(() => useSeatOrder({ it: item, d, buys })); act(() => h.result.current.moneyBox.type("1000"));
  const first = h.result.current, less = first.moneyBox.less!; expect(first.canSend).toBe(false); act(() => h.result.current.moneyBox.type((Number(less) / 1e6).toFixed(2))); const o = h.result.current, q = o.q!, worst = quoteFor(pricedInput(LC, o.base, CAP, 0n), buys, q)!.limitPx;
  const p = await planEnter({ ctx: s.ctx, pool: x.keys, wallet: me, key: key.publicKey, amount: less }), r = deliver(w, [wallet])(p.instructions as any, p.signers as any) as any; invalidateReads(); expect(r.ok).toBe(true);
  const v0 = (await po.readSeat(s.conn, x.keys, me))!, ord = { seat: v0.address, seq: v0.seq, qty: q, worst, buys, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, b = po.orderMessage(ord), f = desk.fill({ order: b.toString("base64"), sig: Buffer.from(nacl.sign.detached(new Uint8Array(b), key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v0.portfolio.toBase58() }) as any; invalidateReads(); const v = (await readSeatView(s.ctx, x.keys, me))!;
  expect(first.stop).toContain("less"); expect({ stop: o.stop, can: o.canSend }).toEqual({ stop: null, can: true }); expect(f).toMatchObject({ ok: true }); expect(v.account.positions[0]!.notional).toBeGreaterThan(190n * U); expect(v.account.positions[0]!.notional).toBeLessThanOrEqual(CAP);
}, 60_000);
