// @vitest-environment node
/**
 * The markets have moved to another dex and another launcher config, and a page that knows only the new ones: a trader's seat, the creator's liquidity and fees, and somebody's loss buffer in the
 * earlier dex are found on the REAL programs, and taken out to the last cent by the app's own plans and sender. How to run: way-out-walk.it.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }) }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; } }));
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { EnginePlan } from "@/lib/engine/types";
import { bufferState, planBufferAdd, planBufferAsk, planBufferKeep, planBufferTake } from "@/lib/engine/addons/buffer";
import { poolsElsewhere, readBuffers, readElsewhere, readLeft } from "@/lib/engine/addons/my-money";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { closedMarketsOf, readMarketItems } from "@/lib/engine/addons/views/read";
import { planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { planOf } from "@/lib/engine/addons/seat/plans";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, movedOn, realWorld, sitDown, walletOf } from "./real-world";

afterEach(() => vi.restoreAllMocks());
describe.skipIf(!SDK)("money from before the markets moved", () => {
  it("seat, liquidity, fees and loss buffer: found from the new dex, and all of it comes out", async () => {
    forgetScans(); const s = await realWorld(), { w, x, wallet, desk } = s, trader = wallet.publicKey, creator = x.creator as Keypair, owner = creator.publicKey, saver = Keypair.generate(); w.fund(saver.publicKey);
    vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
    const mint = s.ctx.lean.deployment.quoteMint, ata = (k: PublicKey) => getAssociatedTokenAddressSync(mint, k), has = (k: PublicKey): bigint => (w.exists(ata(k)) ? w.tokens(ata(k)) : 0n);
    const press = (who: Keypair, plan: () => Promise<EnginePlan>, ctx: AddonsContext) => { invalidateReads(); net.send = deliver(w, [who]); return runPlan({ ctx, wallet: walletOf(who.publicKey), sleep: async () => {} }, "x", plan); };
    // before the move: a trade that pays fees, and $200 in the loss buffer
    await sitDown(s, 1_000n * U, 10n * U); w.tick(x, desk.price);
    const src = w.tokenAccount(saver.publicKey, 200n * U); w.send([createAssociatedTokenAccountIdempotentInstruction(saver.publicKey, ata(saver.publicKey), saver.publicKey, mint), createTransferInstruction(src, ata(saver.publicKey), saver.publicKey, 200n * U)], [saver]).must();
    await press(saver, () => planBufferAdd(s.ctx, { market: x.market, owner: saver.publicKey, amount: 200n * U }), s.ctx);

    const now = movedOn(s.ctx), none = new Set<string>(); expect(now.lean.deployment.dex.equals(x.keys.dex)).toBe(false);
    // everybody is told what they have there
    const sum = async (k: PublicKey) => { invalidateReads(); return readElsewhere(now, k, none); };
    expect((await sum(trader)).sum).toBeGreaterThan(900n * U); expect((await sum(owner)).sum).toBeGreaterThan(49_000n * U); expect((await sum(saver.publicKey)).sum).toBeGreaterThanOrEqual(199n * U); expect((await sum(Keypair.generate().publicKey))).toEqual({ sum: 0n, unread: 0 });
    const card = closedMarketsOf(await readMarketItems(now, owner)); expect(card).toMatchObject([{ earlier: true, holds: true }]); expect(card[0]!.riskCfg!.equals(x.keys.cfg)).toBe(true); expect(card[0]!.record!.equals(x.record)).toBe(true);
    expect(closedMarketsOf(await readMarketItems(now, trader))).toEqual([]); // nobody else's page shows it

    // the trader leaves by the list of the portfolio
    for (let i = 0; i < 40; i++) { invalidateReads(); const l = (await readLeft(now, trader, none)).left[0]; if (!l) break; if (l.steps[0]) await press(wallet, () => planOf[l.steps[0]!]({ ctx: now, pool: l.pool, wallet: trader }), now); w.tick(x, desk.price); }
    expect((await sum(trader)).sum).toBe(0n); expect(has(trader)).toBeGreaterThan(985n * U);

    // the creator: the fees, then the liquidity to the last atom
    const e = (await readEarnings(now, [x.record])).get(x.market.toBase58())!; expect(e.claimable).toBeGreaterThan(0n); const had = has(owner);
    await press(creator, () => planClaim(now, { record: x.record, payer: owner }), now); expect(has(owner) - had).toBe(e.claimable);
    const st = await readLiquidity(now, { cfgAddress: x.keys.cfg, wallet: owner }), before = has(owner); expect(st.book!.capital).toBeGreaterThan(49_000n * U);
    await press(creator, () => planLpWithdraw(now, { owner, st, amount: st.book!.capital }), now); expect(has(owner) - before).toBe(st.book!.capital); invalidateReads(); expect((await poolsElsewhere(now, owner)).every((p) => p.empty)).toBe(true);

    // the loss buffer: asked, kept, asked again, and taken after its waiting time
    const stake = async () => { invalidateReads(); return (await readBuffers(now, saver.publicKey))[0]; }, at = { receipt: (await stake())!.address, owner: saver.publicKey, dex: (await stake())!.pool.pool.dex };
    await press(saver, () => planBufferAsk(now, at), now); expect(bufferState((await stake())!).at).toBe("waiting"); await press(saver, () => planBufferKeep(now, at), now); expect(bufferState((await stake())!).at).toBe("in");
    await press(saver, () => planBufferAsk(now, at), now); w.warp(5_000n); const ready = bufferState((await stake())!); expect(ready.at).toBe("ready"); const pays = ready.at === "ready" ? ready.pays : 0n; expect(pays).toBeGreaterThanOrEqual(199n * U);
    await press(saver, () => planBufferTake(now, { ...at, shown: pays }), now); expect(has(saver.publicKey)).toBe(pays); expect(await stake()).toBeUndefined(); expect(await sum(saver.publicKey)).toEqual({ sum: 0n, unread: 0 });
  }, 120_000);
});
