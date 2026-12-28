// @vitest-environment node
/** Pack C 4 (rw-final-appc-1227-r3): "You get about" on the REAL programs. The page's own hook and close box say it, then the same close and pay-out are made, and what the wallet got is counted. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import nacl from "tweetnacl";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => null, put: async () => {}, make: async () => null, drop: async () => {} }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ wallet: null, tokenBalance: 0n, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
import { SeatClose } from "@/components/lean/addons/SeatTicket";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { missing } from "@/lib/engine/addons/seat/after-fill";
import { heldOf } from "@/lib/engine/addons/seat/entry";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { planEnter, planLeave } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld } from "../engine/addons/real-world";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
const po = companions.poolOrders, abs = (v: bigint) => (v < 0n ? -v : v), HAS = 50_000n * U;
async function world(price = 100n * U) {
  const s = await realWorld("user", price); Object.assign(s.conn, { getBalance: async () => 0 }); const { w, desk, x } = s, pool = x.keys;
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); __clearProofsForTest(); invalidateReads();
  const dex = await s.ctx.lean.client.getDex(), mark = () => w.market(x.market).markPrice as bigint;
  const trader = async (money: bigint, qty: bigint, buys: boolean) => {
    const wallet = Keypair.generate(), me = wallet.publicKey, key = Keypair.generate(), ata = getAssociatedTokenAddressSync(dex.quoteMint, me), base = { ctx: s.ctx, pool, wallet: me }; w.fund(me);
    w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, dex.quoteMint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [wallet]).must();
    const go = async (plan: Promise<any>) => { const p = await plan, r = deliver(w, [wallet])(p.instructions, p.signers) as any; invalidateReads(); if (!r.ok) throw new Error(`refused (${r.code})`); return p; };
    const view = async () => { invalidateReads(); return (await readSeatView(s.ctx, pool, me))!; }, limits = async () => (await readLimitsInput(s.ctx, pool.cfg, (await view()).seat.portfolio)).input;
    /** as the servers send it: both accounts are brought up to date in front of the fill */
    const order = async (q: bigint, up: boolean, reduceOnly = false) => {
      const v = (await po.readSeat(s.conn, pool, me))!, bytes = po.orderMessage({ seat: v.address, seq: v.seq, qty: q, worst: up ? desk.price * 2n : desk.price / 2n, buys: up, reduceOnly, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n });
      const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, key.secretKey)).toString("base64"), key: key.publicKey.toBase58(), portfolio: v.portfolio.toBase58() }); invalidateReads(); expect(r).toMatchObject({ ok: true });
    };
    await go(planEnter({ ...base, key: key.publicKey, amount: money })); w.tick(x, desk.price, 1n); await order(qty, buys);
    /** the page for this wallet now: its close box in words, and its desk */
    const page = async (): Promise<{ says: string; owes: string | null; d: SeatDesk }> => {
      const v = await view(), limitsInput = await limits(), mk = w.market(x.market), p = desk.price; let d!: SeatDesk;
      m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; m.lane = { state: () => ({ alive: 3, away: false, slot: w.slot, prices: [p, p, p], capUsd: null, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => w.slot };
      const item = { address: x.market, riskCfg: pool.cfg, bySeat: true, seat: v, asset: "COIN", unitExp: 0, markPrice: mark(), limitsInput, margins: { imBps: mk.imBps, mmBps: mk.mmBps, tradeFeeBps: mk.tradeFeeBps }, coreState: mk, funding: { kind: "none" }, trading: { stage: "ready" }, status: 0 } as any;
      const Page = () => { d = useSeat(s.ctx, item, async () => {}); return createElement(SeatClose, { it: item, d }); };
      const html = renderToStaticMarkup(createElement(SWRConfig, { value: { provider: () => new Map() } }, createElement(Page))), of = (id: string) => new RegExp(`data-testid="${id}"[^>]*>(.*?)</p>`).exec(html)?.[1] ?? null;
      return { says: of("seat-close-gets")?.split('<span data-testid="seat-close-owed"')[0]!.replace(/<[^>]+>/g, "") ?? "nothing", owes: of("seat-close-owed")?.replace(/<[^>]+>/g, "") ?? null, d };
    };
    /** closes, and sends the money on as the page does (useSeat thenOut): what the wallet got */
    const closes = async (q: bigint) => { const was = heldOf(await view()); await order(q, was < 0n, true); const v = await view(), held = heldOf(v), most = payOut(abs(was), v, await limits())!, had = w.tokens(ata) as bigint; await go(planLeave({ ...base, held, ...(held !== 0n ? { amount: most } : {}) })); return (w.tokens(ata) as bigint) - had; };
    return { view, limits, order, page, closes, put: (amount: bigint) => go(planEnter({ ...base, amount })), take: (amount: bigint) => go(planLeave({ ...base, amount })) };
  };
  /** the market's price walks there in the steps that it takes, the servers with it; nobody trades */
  const walk = (to: bigint) => { for (let i = 0; i < 900 && mark() !== to; i++) { const at = mark(), next = to > at ? (at * 10_060n) / 10_000n : (at * 9_940n) / 10_000n; w.warp(30n); w.post(x, to > at ? (next > to ? to : next) : next < to ? to : next); w.crank(x); } desk.price = mark(); invalidateReads(); expect(mark()).toBe(to); };
  return { ...s, trader, walk };
}
const said = (t: string) => { const v = /about \$([\d,]+\.\d\d)/.exec(t)?.[1]; if (!v) throw new Error(`no figure: ${t}`); return BigInt(v.replace(/[,.]/g, "")) * 10_000n; }, cents = (v: bigint) => v - (v % 10_000n), cent = (a: bigint, b: bigint) => expect(abs(a - b), `${a} / ${b}`).toBeLessThanOrEqual(10_000n);
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("what a close brings to the wallet, as the page says it before the press", () => {
  it.each([["long, 3 % up", true, 103n], ["long, 8 % up", true, 108n], ["short, 8 % down", false, 92n], ["long, 3 % down", true, 97n], ["the price stands", true, 100n]] as const)("1: all of it, %s and nobody traded since: the wallet gets what \"You get about\" said", async (_n, buys, to) => {
    const t = await world(), a = await t.trader(1_000n * U, 10n * U, buys); if (to !== 100n) t.walk(to * U);
    const p = await a.page(), worth = (await a.view()).account.equity; cent(said(p.says), worth); expect(p.owes).toBeNull(); expect(cents(await a.closes(po.ALL))).toBe(said(p.says));
  }, 120_000);
  it("1: a gain that the market cannot pay with the close: the page promises only what is sure, and says what depends on others", async () => {
    // another trader is short against this long: his loss is not settled, the vault holds nothing, and Core pays a gain all or not at all
    const t = await world(), b = await t.trader(1_000n * U, 10n * U, false), a = await t.trader(1_000n * U, 10n * U, true); expect(heldOf(await b.view())).toBe(-10n * U); t.walk(103n * U);
    const p = await a.page(), worth = (await a.view()).account.equity, sure = said(p.says), more = said(p.owes!.replace("About", "about")); cent(more, 30n * U); cent(sure + more, worth); expect(p.owes).toContain("once others have settled their losses");
    const got = await a.closes(po.ALL); expect(got).toBeGreaterThanOrEqual(sure); expect(got).toBeLessThanOrEqual(sure + more + 10_000n);
  }, 120_000);
  it("1: the vault's account was not read (the list): a gain is not left out, the line stays away until it is known", async () => {
    const t = await world(), a = await t.trader(1_000n * U, 10n * U, true); t.walk(103n * U); const v = await a.view(), lp = v.core!.lp; expect(lp).toBeTruthy(); const { afterFill, owedAfter } = await import("@/lib/engine/addons/seat/after-fill");
    const blind = afterFill(t.ctx, { ...v, core: { ...v.core!, lp: undefined } }, false, { px: t.desk.price, qty: 10n * U })!; expect(blind.core!.lp).toBeUndefined(); expect(owedAfter(blind)).toBeGreaterThan(29n * U);
    const { d } = await a.page(); expect(d.comes!(10n * U, t.desk.price)).not.toBeNull(); Object.assign(d.view!.core!, { lp: undefined }); expect(d.comes!(10n * U, t.desk.price)).toBeNull();
  }, 120_000);
  it("5: half of it near the liquidation price: the fill itself raises the market's leverage limit, and the page counts with the one after it", async () => {
    const t = await world(), a = await t.trader(1_000n * U, 18n * U, true); t.walk(65n * U); const was = (await a.limits()).cfg.ceilX100, told = (await a.page()).d.comes!(9n * U, t.desk.price)!;
    const got = await a.closes(9n * U); expect((await a.limits()).cfg.ceilX100).toBeGreaterThan(was); expect(got).toBeGreaterThan(100n * U); cent(typeof told === "bigint" ? told : told.out, got);
  }, 120_000);
  it("9: a price that moved, a loss that was booked and money that was put in are no money that left; a withdrawal is", async () => {
    const t = await world(), a = await t.trader(1_000n * U, 10n * U, true), was = await a.view(); t.walk(80n * U); await a.put(50n * U); expect((await a.view()).account.equity).toBeLessThan(860n * U); expect(missing(was, await a.view(), 50n * U)).toBe(false);
    await a.take(100n * U); expect(missing(was, await a.view(), 50n * U)).toBe(true);
  }, 120_000);
});
