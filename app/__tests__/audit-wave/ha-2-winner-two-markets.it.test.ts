// @vitest-environment node
/** A trader of a Pyth market (open dex) closes at a gain while the price lives, and presses Withdraw. Somebody else has an ordinary Core account with positions in this market and in another one. CONTROL: nobody / a stranger with this market only. */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }) }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; } }));
import type { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, trade, type Portfolio } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { waysHere } from "@/lib/engine/addons/seat/way-out";
import { readLeft } from "@/lib/engine/addons/my-money";
import { readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, movedOn, realWorld, sitDown, walletOf } from "../engine/addons/real-world";
const say = (t: string) => process.stderr.write(`${t}\n`), PO = companions.poolOrders;
afterEach(() => { vi.restoreAllMocks(); invalidateReads(); forgetScans(); });
describe.skipIf(!SDK)("a winner's own withdrawal beside somebody's ordinary Core account (open dex)", () => {
  for (const pulled of [false, true]) for (const kind of ["nobody", "this market only", "this market first, another second", "another first, this market second"]) it(`${kind}${pulled ? ", the page after the move" : ""}`, async () => {
    const s = await realWorld("verified", 100n * U), { w, x, desk, conn } = s, k = s.wallet, me = k.publicKey, core = w.programs.percolator, ctx = pulled ? movedOn(s.ctx) : s.ctx, pool = x.keys; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
    const id = (m: PublicKey): bigint => w.market(m).marketId, legs = (p: PublicKey) => (w.portfolio(p) as Portfolio).legs, account = await sitDown(s, 2_000n * U, 5n * U, true); { const { Keypair } = await import("@solana/web3.js"), k2 = Keypair.generate(); w.fund(k2.publicKey); w.post(x, w.market(x.market).markPrice); w.crank(x); await sitDown({ ...s, wallet: k2 }, 2_000n * U, 5n * U, false); }
    if (kind !== "nobody") {
      const a = await w.trader(1_000n * U), b = await w.trader(1_000n * U), X = kind.includes("another") ? w.addMarket("X", {}, 100n * U).key as PublicKey : null, order = !X ? [x.market] : kind.startsWith("this") ? [x.market, X] : [X, x.market], open: PublicKey[] = [];
      for (const m of order) { w.post(x, w.market(x.market).markPrice); w.crank(x).must(); if (X) w.price(w.markets.find((q: { key: PublicKey }) => q.key.equals(X)), 100n * U); open.push(m);
        const o = [...open].sort((p, q) => (id(p) < id(q) ? -1 : 1)).map((market) => ({ market, qty: market.equals(m) ? U / 10n : 0n })); w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: b.portfolio, sellerPortfolio: a.portfolio, buyer: b.kp.publicKey, seller: a.kp.publicKey, orders: o })], [a.kp, b.kp]).must(); }
    }
    for (let i = 0; i < 120; i++) { const p = w.market(x.market).markPrice as bigint; w.warp(10n); w.post(x, p + (p * 5n) / 10_000n); w.crank(x); desk.price = w.market(x.market).markPrice; }
    const nacl = (await import("tweetnacl")).default, v = (await PO.readSeat(conn, pool, me))!, o = { seat: v.address, seq: v.seq, qty: PO.ALL, worst: desk.price / 2n, buys: false, reduceOnly: true, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, m = PO.orderMessage(o);
    w.send([PO.fresh(pool, pool.lpPortfolio)]); const r = desk.fill({ order: m.toString("base64"), sig: Buffer.from(nacl.sign.detached(m, k.secretKey)).toString("base64"), key: me.toBase58(), portfolio: account.toBase58() }); expect(r.ok).toBe(true);
    const at = legs(account), own = w.portfolio(account).capital, ata = getAssociatedTokenAddressSync(w.mint.publicKey, me); invalidateReads(); forgetScans(); const log: string[] = [`price ${w.market(x.market).markPrice}, free ${own}, gain waiting ${at.map((l) => l.posPnl)}`]; const refused: unknown[] = []; net.send = deliver(w, [k], (c) => refused.push(c)) as never;
    for (let i = 0; i < 3 && w.exists(PO.deriveSeat(pool.program, pool.cfg, me)[0]); i++) {
      let offers = "-"; try { if (pulled) offers = JSON.stringify((await readLeft(ctx, me, new Set())).left.map((q) => q.steps)); else { const sv = await readSeatView(ctx, pool, me); offers = String(waysHere(sv!, { address: x.market, coreState: w.market(x.market) }, w.slot).steps); } } catch (e) { offers = `READ FAILED: ${(e as Error).message}`; }
      await runPlan({ ctx, wallet: walletOf(me), sleep: async () => {} } as never, "take", () => planLeave({ ctx, pool, wallet: me })).then(() => log.push(`offers ${offers}; Withdraw: sent`), (e: Error) => log.push(`offers ${offers}; Withdraw: ${e.message} ${refused.join()}`)); w.warp(3n); invalidateReads(); forgetScans();
    }
    const typed = w.exists(PO.deriveSeat(pool.program, pool.cfg, me)[0]) ? (w.exists(ata) ? w.tokens(ata) as bigint : 0n) : null;
    if (typed !== null) { const free = w.portfolio(account).capital as bigint; await runPlan({ ctx, wallet: walletOf(me), sleep: async () => {} } as never, "part", () => planLeave({ ctx, pool, wallet: me, amount: free })).then(() => log.push(`a typed amount ${free}: sent`), (e: Error) => log.push(`a typed amount: ${e.message}`)); say(`   typed: ${w.exists(ata) ? w.tokens(ata) : 0}`); }
    const got = typed ?? (w.exists(ata) ? w.tokens(ata) as bigint : 0n), st = await readLiquidity(ctx, { cfgAddress: pool.cfg, wallet: x.creator.publicKey }).then((q) => `by ${(q as { by?: unknown }).by} locked ${q.locked} ${q.book?.capital}`, (e: Error) => `READ FAILED: ${e.message}`);
    say(`== ${kind}${pulled ? ", the page after the move" : ""}: came to the wallet ${got} | ${log.join(" | ")} | creator's page: ${st}`); expect(got).toBeGreaterThanOrEqual(own);
  }, 120_000);
});
