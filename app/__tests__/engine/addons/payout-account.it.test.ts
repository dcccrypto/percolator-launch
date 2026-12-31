// @vitest-environment node
/**
 * A creator hands their usual token account to another key, or it is frozen, on the REAL programs: the claim pays into another account of theirs, and the payout in front of a stake goes through, so those who are
 * staked get their part of what was earned before. One case does not fit in one transaction: the first payout of all under four parts, when the protocol's account, the buffer's and a further one
 * of the creator's are all still to be made. There the stake goes in without the payout (it was refused before), and the claim or the helper pays it.
 */
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { AuthorityType, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createSetAuthorityInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { planBufferAdd, readBuffers } from "@/lib/engine/addons/buffer";
import { launchCfg, planClaim, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { planWireSize } from "@/lib/engine/addons/views/enable";
import { forgetScans } from "@/lib/engine/scan";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "./real-world";

/** the market that `make` makes is under the split of four parts, as every launch is now (the SDK's test world reads no setting for it) */
async function inFourParts<T>(make: () => Promise<T>): Promise<T> {
  const { LaunchWorld } = (await import(/* @vite-ignore */ `${SDK}/test/e2e/launch-world.ts`)) as { LaunchWorld: { prototype: { userMarket: (...a: unknown[]) => unknown; fourParts: () => void } } };
  const was = LaunchWorld.prototype.userMarket;
  LaunchWorld.prototype.userMarket = function (this: typeof LaunchWorld.prototype, ...a: unknown[]) { this.fourParts(); return was.apply(this, a); };
  try { return await make(); } finally { LaunchWorld.prototype.userMarket = was; }
}

describe.skipIf(!SDK)("the creator's usual token account belongs to somebody else", () => {
  it.each([
    // [name, four parts, this market has paid before, the protocol's account is there, the usual account is frozen, the payout goes in front]
    ["three parts, the first payout of all", false, false, false, false, true],
    ["three parts, the usual account frozen", false, false, false, true, true],
    ["four parts, a market that has paid before", true, true, true, false, true],
    ["four parts, a market's first payout after another market paid", true, false, true, false, true],
    ["four parts, the first payout of all: too long to go in front", true, false, false, false, false],
  ] as const)("the claim and the stake go through with another account of the creator's (%s)", async (_name, four, paidBefore, protocolPaid, frozen, inFront) => {
    const s = await (four ? inFourParts(() => realWorld("user", 100n * U, 50_000n * U)) : realWorld("user", 100n * U, 50_000n * U)), { w, x, ctx } = s, creator = x.creator as Keypair, mint = w.mint.publicKey, at = (k: Keypair) => getAssociatedTokenAddressSync(mint, k.publicKey);
    expect((await readEarnings(ctx, [x.record])).get(x.market.toBase58())!.liquidityBps).toBe(four ? 4_800n : 0n);
    const fresh = () => { invalidateReads(); forgetScans(); }, waits = (): bigint => w.market(x.market).rewardAccrued;
    const send = (list: TransactionInstruction[], keys: Keypair[]) => { const r = deliver(w, keys)(list, []) as { ok: boolean; code?: unknown }; expect(r.ok, `code ${r.code}`).toBe(true); fresh(); };
    const newcomer = () => { const k = Keypair.generate(); w.fund(k.publicKey); const src = w.tokenAccount(k.publicKey, 500n * U); send([createAssociatedTokenAccountIdempotentInstruction(k.publicKey, at(k), k.publicKey, mint), createTransferInstruction(src, at(k), k.publicKey, 500n * U)], [k]); return k; };
    // as the wallet sends it: it pays the network fee itself, with the three compute lines of lib/tx in front (planWireSize counts the same)
    const stake = async (k: Keypair) => {
      const p = await planBufferAdd(ctx, { market: x.market, owner: k.publicKey, amount: 500n * U }); expect(planWireSize(p, k.publicKey)).toBeLessThanOrEqual(1_232);
      const t = new Transaction().add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...p.instructions);
      t.feePayer = k.publicKey; t.recentBlockhash = w.svm.latestBlockhash(); t.sign(k, ...p.signers);
      const r = w.sendSigned(t) as { ok: boolean; code?: unknown; logs?: string }; expect(r.ok, `code ${r.code} ${r.logs}`).toBe(true); fresh(); return p;
    };
    const worth = async (k: Keypair) => (await readBuffers(ctx, k.publicKey))[0]!.worth;
    const first = newcomer(); await stake(first);
    if (paidBefore) { await sitDown({ ...s, wallet: (() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; })() }, 2_000n * U, 10n * U); send((await planClaim(ctx, { record: x.record, payer: creator.publicKey })).instructions, [creator]); expect(waits()).toBe(0n); }
    send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, at(creator), creator.publicKey, mint), ...(frozen ? [] : [createSetAuthorityInstruction(at(creator), creator.publicKey, AuthorityType.AccountOwner, Keypair.generate().publicKey)])], [creator]);
    if (frozen) { const d = Buffer.from(w.data(at(creator))); d[108] = 2; w.setData(at(creator), TOKEN_PROGRAM_ID, d); fresh(); }
    if (protocolPaid && !paidBefore) { const owner = (await launchCfg(ctx)).cfg.protocolOwner; send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, getAssociatedTokenAddressSync(mint, owner, true), owner, mint)], [creator]); }
    await sitDown({ ...s, wallet: (() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; })() }, 2_000n * U, 10n * U); expect(waits()).toBeGreaterThan(0n);
    // the payout in front of the next stake: without another account the whole stake is refused (908), and the fees go on waiting
    const waited = waits(), had = await worth(first), bufferBefore = w.market(x.market).buffer as bigint, second = newcomer(), p = await stake(second);
    expect(p.once).toBeUndefined(); // (merged plans name none)
    expect(p.instructions.some((i) => i.programId.equals(w.addons.launcher))).toBe(inFront); expect(waits()).toBe(inFront ? 0n : waited);
    if (inFront) { expect((w.market(x.market).buffer as bigint) - bufferBefore).toBeGreaterThan(0n); expect(await worth(first)).toBeGreaterThan(had); expect(await worth(second)).toBeLessThanOrEqual(500n * U); }
    // and a claim of the creator's own
    await sitDown({ ...s, wallet: (() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; })() }, 2_000n * U, 10n * U); expect(waits()).toBeGreaterThan(0n);
    const e = (await readEarnings(ctx, [x.record])).get(x.market.toBase58())!, plan = await planClaim(ctx, { record: x.record, payer: creator.publicKey });
    expect(planWireSize(plan, creator.publicKey)).toBeLessThanOrEqual(1_232); const into = plan.instructions.at(-1)!.keys[9]!.pubkey, before = w.exists(into) ? (w.tokens(into) as bigint) : 0n;
    send(plan.instructions, [creator]); expect(waits()).toBe(0n); expect(into.equals(at(creator))).toBe(false); expect((w.tokens(into) as bigint) - before).toBe(e.claimable); expect(w.data(into).subarray(32, 64).equals(creator.publicKey.toBuffer())).toBe(true);
  }, 300_000);
});
