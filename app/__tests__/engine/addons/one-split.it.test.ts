// @vitest-environment node
/**
 * The one split of the trading fee on the REAL programs: what the page says waits is what a claim pays, to all four, and whoever puts money into a loss buffer gets nothing of what was earned before them.
 * Both splits run: the one of four parts, which every launch gets now, and the older one of three, which markets made before still have.
 */
import { describe, expect, it } from "vitest";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planBufferAdd, readBuffers, sendBufferAdd } from "@/lib/engine/addons/buffer";
import { planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import type { EnginePlan } from "@/lib/engine/types";
import { planWireSize } from "@/lib/engine/addons/views/enable";
import { forgetScans } from "@/lib/engine/scan";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, inFourParts, realWorld, sitDown } from "./real-world";

describe.skipIf(!SDK)("the split of the trading fee", () => {
  it.each([["four parts", true], ["three parts", false]] as const)("a claim pays what the page says; a deposit into the buffer comes after a payout (%s)", async (_name, FOUR) => {
    const make = () => realWorld("user", 100n * U, 50_000n * U), s = FOUR ? await inFourParts(make) : await make(), { w, x, ctx } = s, creator = x.creator as Keypair, at = (k: Keypair) => getAssociatedTokenAddressSync(w.mint.publicKey, k.publicKey), of = (k: Keypair): bigint => (w.exists(at(k)) ? w.tokens(at(k)) : 0n);
    const fresh = () => { invalidateReads(); forgetScans(); }, waits = (): bigint => w.market(x.market).rewardAccrued, pool = () => w.portfolio(x.keys.lpPortfolio).capital as bigint, buffer = () => w.market(x.market).buffer as bigint;
    const read = async () => { fresh(); return (await readEarnings(ctx, [x.record])).get(x.market.toBase58())!; };
    const send = (list: TransactionInstruction[], keys: Keypair[]) => { const r = deliver(w, keys)(list, []) as { ok: boolean; code?: unknown }; expect(r.ok, `code ${r.code}`).toBe(true); };
    const newcomer = () => { const k = Keypair.generate(); w.fund(k.publicKey); const src = w.tokenAccount(k.publicKey, 500n * U); send([createAssociatedTokenAccountIdempotentInstruction(k.publicKey, at(k), k.publicKey, w.mint.publicKey), createTransferInstruction(src, at(k), k.publicKey, 500n * U)], [k]); fresh(); return k; }, add = (k: Keypair) => planBufferAdd(ctx, { market: x.market, owner: k.publicKey, amount: 500n * U });
    const comes = async (k: Keypair) => { const p = await add(k); expect(planWireSize(p, k.publicKey)).toBeLessThanOrEqual(1_232); const r = deliver(w, [k])(p.instructions, p.signers) as { ok: boolean; code?: unknown }; expect(r.ok, `code ${r.code}`).toBe(true); fresh(); return p.instructions.some((i) => i.programId.equals(w.addons.launcher)); };
    const worth = async (k: Keypair) => (await readBuffers(ctx, k.publicKey))[0]!.worth, first = newcomer(); expect(await comes(first)).toBe(false); // nothing waits: the deposit goes alone
    await sitDown(s, 2_000n * U, 10n * U);
    const all = waits(), e = await read(); expect(all).toBeGreaterThan(0n); expect([e.shareBps, e.liquidityBps, e.bufferBps]).toEqual(FOUR ? [1_600n, 4_800n, 1_600n] : [6_800n, 0n, 1_200n]);
    const had = { me: of(creator), them: of(w.protocol), pool: pool(), buffer: buffer() }, p = await planClaim(ctx, { record: x.record, payer: creator.publicKey }); expect(planWireSize(p, creator.publicKey)).toBeLessThanOrEqual(1_232);
    send(p.instructions, [creator]); const part = (bps: bigint) => (all * bps) / 10_000n;
    expect(waits()).toBe(0n); expect(of(creator) - had.me).toBe(e.claimable); expect(pool() - had.pool).toBe(e.liquidityWaits); expect(of(w.protocol) - had.them).toBe(part(2_000n)); expect(buffer() - had.buffer).toBe(part(e.bufferBps));
    expect(e.claimable + e.liquidityWaits + part(2_000n) + part(e.bufferBps)).toBe(all); if (FOUR) expect(e.claimable).toBe(part(1_600n)); else expect(e.liquidityWaits).toBe(0n);
    const after = await read(); expect(after.claimed).toBe(e.claimable); expect(after.intoLiquidity).toBe(e.liquidityWaits); expect(after.claimable).toBe(0n);
    await expect(planClaim(ctx, { record: x.record, payer: creator.publicKey })).rejects.toThrow("nothing to claim");

    // fees wait again, and somebody new comes into the buffer
    await sitDown({ ...s, wallet: (() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; })() }, 2_000n * U, 10n * U); expect(waits()).toBeGreaterThan(0n);
    const earlier = await worth(first), waiting = waits(), k = newcomer(); expect(await comes(k)).toBe(true); expect(waits()).toBe(0n);
    expect(await worth(k)).toBeLessThanOrEqual(500n * U); expect(await worth(k)).toBeGreaterThan(499n * U); expect((await worth(first)) - earlier).toBeGreaterThan((waiting * e.bufferBps * 99n) / 1_000_000n);

    // two at once: both saw the same fees wait. The second one's pay-out finds nothing, and the stake goes in alone, with one more look and no error
    await sitDown({ ...s, wallet: (() => { const k_ = Keypair.generate(); w.fund(k_.publicKey); return k_; })() }, 2_000n * U, 10n * U); expect(waits()).toBeGreaterThan(0n);
    const late = newcomer(), quick = newcomer(), tried: string[] = []; let ahead = false;
    const sender = async ({ plan }: { plan: EnginePlan }) => {
      if (!ahead) { ahead = true; expect(await comes(quick)).toBe(true); }
      const r = deliver(w, [late])(plan.instructions, plan.signers) as { ok: boolean; code?: unknown }; tried.push(r.ok ? "in" : String(r.code)); if (!r.ok) throw new Error(`failed: custom program error: 0x${Number(r.code).toString(16)}`); return "sig";
    };
    await sendBufferAdd({ ctx, wallet: { publicKey: late.publicKey } as never, sender: sender as never, sleep: async () => {} }, "stake", { market: x.market, owner: late.publicKey, amount: 500n * U }); fresh();
    expect(tried).toEqual(["909", "in"]); expect(await worth(late)).toBeGreaterThan(499n * U);
    // a refusal for another reason is not sent a second time
    let n = 0; await expect(sendBufferAdd({ ctx, wallet: { publicKey: late.publicKey } as never, sender: (async () => { n++; throw new Error("failed: custom program error: 0x38e"); }) as never, sleep: async () => {} }, "stake", { market: x.market, owner: late.publicKey, amount: 500n * U })).rejects.toThrow(); expect(n).toBe(1);
    // the node still shows the fees that were paid out: the second one goes without a pay-out all the same. One that was signed is not sent again
    await sitDown({ ...s, wallet: (() => { const k_ = Keypair.generate(); w.fund(k_.publicKey); return k_; })() }, 2_000n * U, 10n * U); expect(waits()).toBeGreaterThan(0n);
    const paysOut: boolean[] = [], none = () => new Error("failed: custom program error: 0x38d"), stake = (signed: boolean) => { fresh(); paysOut.length = 0; return sendBufferAdd({ ctx, wallet: { publicKey: late.publicKey, signTransaction: async (t: unknown) => t } as never, sender: (async ({ plan, wallet }: { plan: EnginePlan; wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { if (signed) await wallet.signTransaction({}); paysOut.push(plan.instructions.some((i) => i.programId.equals(w.addons.launcher))); if (paysOut.length === 1) throw none(); return "sig"; }) as never, sleep: async () => {} }, "stake", { market: x.market, owner: late.publicKey, amount: 500n * U }); };
    await stake(false); expect(paysOut).toEqual([true, false]); await expect(stake(true)).rejects.toThrow(); expect(paysOut).toEqual([true]);
  }, 300_000);
});
