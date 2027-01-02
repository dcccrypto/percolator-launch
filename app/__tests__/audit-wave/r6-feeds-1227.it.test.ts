// @vitest-environment node
/**
 * Round 6 (27 Dec), on the REAL programs: what a launch takes from the wallet in SOL is never more than what the page says before it, step by step, and a wallet that has just what is asked opens its
 * market. And a stake whose withdrawal is asked for is known to the page that offers to finish the launch. (The world is packb4's.)
 */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, unfinishedHere } from "@/lib/engine/addons/token-launch";
import * as LAUNCH from "@/lib/engine/addons/token-launch";
import { planBufferAsk, readBuffers } from "@/lib/engine/addons/buffer";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { invalidateReads } from "@/lib/engine/poll";
import { resetRentCache } from "@/lib/engine/rent";
import { SDK, U, realWorld } from "../engine/addons/real-world";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
const HAS = 5_000n * U, LP = 1_000n * TU;
/** what the page asks for: before round 6 one number for everything */
const said = (perByte: number): { market: number; price: number; open: number; needs: number } => (LAUNCH as Any).launchSol?.(perByte) ?? { market: 15_000_000 * 0.7, price: 5_000, open: 0, needs: 15_000_000 };
const person = async (sol?: number) => {
  resetRentCache(); const s = await realWorld(), { w, x, conn, ctx } = s, creator = Keypair.generate(), me = creator.publicKey, mint = ctx.lean.deployment.quoteMint, perByte = Number(w.svm.minimumBalanceForRentExemption(0n)) / 128; w.fund(me);
  const ata = getAssociatedTokenAddressSync(mint, me); w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, mint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [creator]).must();
  const lamports = (): number => Number(w.svm.getBalance(me.toBase58()));
  const put = (ixs: Transaction["instructions"], by: Keypair[]): string => { w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: by[0]!.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...ixs); t.sign(...by); const r = w.sendSigned(t); return r.ok ? "ok" : `refused ${r.code ?? r.logs}`; };
  if (sol !== undefined) expect(put([SystemProgram.transfer({ fromPubkey: me, toPubkey: w.payer.publicKey, lamports: lamports() - sol - 5_000 })], [creator])).toBe("ok");
  const full = Object.assign(Object.create(conn), { getBalance: async () => lamports(), getTokenAccountBalance: async () => ({ value: { amount: `${w.tokens(ata)}` } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }] });
  const c = { ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as Any, store = memoryLaunchStore(), took: Record<string, number> = {};
  const feed = { status: "ready" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, priceUsd: null, flags: [] };
  const o = { stop: "" }, sender = async ({ plan }: Any) => { if (plan.label === o.stop) throw new Error("User rejected the request."); const had = lamports(), r = put(plan.instructions, [creator, ...plan.signers]); if (r !== "ok") throw new Error(r); took[plan.label] = had - lamports(); invalidateReads(); return "sig"; };
  let t = 1_000_000; const deps = { ctx: c, wallet: { publicKey: me, signTransaction: async (tx: Transaction) => tx }, store, feed: async () => feed, sender, now: () => t, sleep: async (ms: number) => { t += ms; } } as Any;
  const token = Keypair.generate().publicKey.toBase58(), launch = (resume?: string) => { invalidateReads(); return launchTokenFlow(deps, { mint: token, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...(resume ? { resume: new PublicKey(resume) } : {}) }).then((r) => r.state.stage as string, (e: Error) => e.message); };
  return { w, c, creator, store, perByte, lamports, took, put, launch, o, wallet: deps.wallet };
};
afterEach(() => { invalidateReads(); resetRentCache(); });

describe.skipIf(!SDK)("what a launch takes in SOL", () => {
  it("each step takes no more than is said beside it, all of them no more than is asked for, and what is asked for is less than 0.002 SOL above", async () => {
    const p = await person(), had = p.lamports(), s = said(p.perByte); expect(await p.launch()).toBe("ready");
    const all = had - p.lamports(), t = p.took, rent = 3_616 * p.perByte; expect(Object.keys(t)).toHaveLength(4); expect(all).toBe(rent + 60_000); // seven accounts and twelve signatures
    expect(t["make the market's accounts"]! + t["create the market and its insurance fund"]!).toBeLessThanOrEqual(s.market); expect(t["set its price"]!).toBeLessThanOrEqual(s.price); expect(t["open the market"]!).toBeLessThanOrEqual(s.open);
    expect(all).toBeLessThanOrEqual(s.needs); expect(s.needs - all).toBeLessThan(2_000_000);
  }, 60_000);
  it("a wallet with a little less than is asked for is told before anything is paid; with just that the market opens", async () => {
    // this wallet signs one step at a time: lib/tx.ts asks 0.01 SOL above the rent at the steps that make an account
    const need = said((await person()).perByte).needs + 10_000_000, less = await person(need - 1); expect(await less.launch()).toMatch(/^Launching takes about 0\.0\d\d SOL/); expect(less.took).toEqual({});
    expect(await (await person(need)).launch()).toBe("ready");
  }, 90_000);
  it("a launch that stopped is not gone on with when the SOL for its other steps is not there", async () => {
    const p = await person(); p.o.stop = "set its price"; await p.launch(); p.o.stop = ""; const record = (await unfinishedHere({ ctx: p.c, store: p.store, creator: p.creator.publicKey }))[0]!.launch.record, before = Object.keys(p.took).length;
    expect(p.put([SystemProgram.transfer({ fromPubkey: p.creator.publicKey, toPubkey: p.w.payer.publicKey, lamports: p.lamports() - 5_000_000 })], [p.creator])).toBe("ok");
    expect(await p.launch(record)).toMatch(/^Launching takes about 0\.0\d\d SOL/); expect(Object.keys(p.took)).toHaveLength(before);
    p.w.fund(p.creator.publicKey); expect(await p.launch(record)).toBe("ready");
  }, 60_000);
});
it.skipIf(!SDK)("a finish at the opening of a market asks the 0.01 SOL also of a wallet that signs together: that step is sent alone", async () => {
  const p = await person(); p.o.stop = "open the market"; await p.launch(); p.o.stop = ""; invalidateReads();
  const record = (await unfinishedHere({ ctx: p.c, store: p.store, creator: p.creator.publicKey }))[0]!.launch.record, before = Object.keys(p.took).length, needs = (LAUNCH as Any).launchSol(p.perByte, "priced").needs as number;
  (p.wallet as Any).signAllTransactions = async (x: unknown) => x;
  expect(p.put([SystemProgram.transfer({ fromPubkey: p.creator.publicKey, toPubkey: p.w.payer.publicKey, lamports: p.lamports() - needs - 5_000 })], [p.creator])).toBe("ok");
  expect(await p.launch(record)).toMatch(/more has to stay in the wallet; this wallet holds /); expect(Object.keys(p.took)).toHaveLength(before);
  p.w.fund(p.creator.publicKey); expect(await p.launch(record)).toBe("ready");
}, 60_000);
it.skipIf(!SDK)("a stake whose withdrawal is asked for is said to be leaving where Finish launch is offered", async () => {
  const p = await person(); p.o.stop = "open the market"; await p.launch(); invalidateReads(); const left = async () => { invalidateReads(); return (await unfinishedHere({ ctx: p.c, store: p.store, creator: p.creator.publicKey }))[0]!; }, u = await left(); expect((u.state as Any).leaving).toBeFalsy();
  const mine = (await readBuffers(p.c, p.creator.publicKey)).find((b: Any) => b.pool.market.toBase58() === u.launch.market)! as Any, ask = await planBufferAsk(p.c, { receipt: mine.address, owner: p.creator.publicKey } as Any) as Any;
  expect(p.put(ask.instructions, [p.creator, ...ask.signers])).toBe("ok"); expect((await left()).state).toMatchObject({ stage: "priced", buffered: true, leaving: true });
}, 60_000);
