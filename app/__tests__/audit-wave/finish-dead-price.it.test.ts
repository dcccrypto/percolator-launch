// @vitest-environment node
/** launch#4240, found and written by 0x-SquidSol: Finish launch, when the token's price has stopped since the launch was left. On the real programs. The second block: the price is back, or stops in the last moment. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { startWindDown } from "@percolator/lean";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, pendingLaunches, type TokenStage } from "@/lib/engine/addons/token-launch";
import { PRICE_GONE } from "@/lib/engine/addons/token-launch/flow";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { MAX_TX_BYTES, planWireSize } from "@/lib/engine/addons/views/enable";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function setup() {
  const s = await realWorld(), { w, x, conn, ctx } = s, creator = Keypair.generate(); w.fund(creator.publicKey);
  const mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, creator.publicKey), src = w.tokenAccount(creator.publicKey, 5_000n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata, creator.publicKey, mint), createTransferInstruction(src, ata, creator.publicKey, 5_000n * U)], [creator]).must();
  const bal = async () => Buffer.from((await conn.getAccountInfo(ata))!.data).readBigUInt64LE(64);
  const full = Object.assign(Object.create(conn), {
    getBalance: async () => 5_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: String(await bal()) } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const fctx = { ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as any;
  const labels: string[] = [];
  const put = (plan: any) => {
    labels.push(plan.label);
    const tx = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...plan.instructions); tx.sign(creator, ...plan.signers);
    const r = w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as never); if (typeof r.err === "function" && r.err()) throw new Error(`svm err: ${r.err()} ${r.meta().logs().slice(-3).join(" | ")}`);
    return "sig";
  };
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t }, store = memoryLaunchStore();
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { w, x, conn: full, fctx, creator, bal, labels, put, wallet, store, args };
}
const stopAt = (at: TokenStage) => (s: TokenStage) => { if (s === at) throw new Error(`closed at ${s}`); };

describe.skipIf(!SDK)("Finish launch after a wait", () => {
  for (const at of ["price", "open"] as const) for (const slots of [2n, 1_000n, 9_100n]) it(`left before "${at}"; ${slots} slots without a post and a crank`, async () => {
    const h = await setup(); let clock = 1_000; const feed = vi.fn(async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
    const d = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sender: (async ({ plan }: any) => h.put(plan)) as never, sleep: async (ms: number) => { clock += ms; }, now: () => clock };
    await launchTokenFlow({ ...d, onStage: stopAt(at) } as never, h.args).then(() => { throw new Error("ran through"); }, (e: Error) => expect(e.message).toMatch(/closed at/));
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, market = new PublicKey(p.market), before = await h.bal(); h.w.warp(slots);
    const r = await launchTokenFlow(d as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => e.message), paid = (before - (await h.bal())) / U, m = h.w.market(market);
    const end = h.w.send([startWindDown(h.fctx.lean.deployment.programs.percolator, { market })], []);
    console.log(`left before "${at}", ${slots} slots: ${paid} USDC went into the vault; the mark is ${h.w.slot - m.lastOracleSlot} slots old, at ${m.maxStaleness} anybody can end the market: ${end.ok ? "ended" : `refused (${end.code})`}; the page says: ${r}`);
    if (slots === 2n) { expect(r).toBe("ready"); expect(paid).toBe(1_000n); } else { expect(paid).toBe(0n); expect(r).toMatch(/Press Finish launch/); }
  }, 60_000);
});

describe.skipIf(!SDK)("the vault is filled together with a price, or not at all", () => {
  const PRICE = 100n * U + 37n;
  const left = async (sender?: (h: Awaited<ReturnType<typeof setup>>, plan: any) => string, /** the feed has stopped too, until the server is asked for it */ sleeps = false, /** the first look at the feed after that */ look?: (info: any) => unknown) => {
    const h = await setup(); let clock = 1_000; const feed = vi.fn(async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
    const base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; }, now: () => clock };
    await launchTokenFlow({ ...base, sender: async ({ plan }: any) => h.put(plan), onStage: stopAt("open") } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(); h.w.warp(9_100n); if (!sleeps) h.w.post(h.x, PRICE); feed.mockClear(); let asked = 0; const wake = feed.getMockImplementation()!; if (sleeps) feed.mockImplementation(async () => { if (!asked++) h.w.post(h.x, PRICE); return wake(); });
    if (look) { const read = h.fctx.conn.getAccountInfo.bind(h.fctx.conn); let n = 0; h.fctx.conn.getAccountInfo = async (k: PublicKey, ...o: unknown[]) => { const got = await read(k, ...o); return k.equals(h.x.source) && !n++ ? look(got) : got; }; }
    const said = await launchTokenFlow({ ...base, sender: async ({ plan }: any) => (sender ? sender(h, plan) : h.put(plan)) } as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => e.message);
    return { h, said, feed, paid: (before - (await h.bal())) / U, m: h.w.market(new PublicKey(p.market)), market: new PublicKey(p.market) };
  };
  it("the token has a price again and nobody has brought it to the market: the same transaction does, nobody can end the market after it, and the server is not asked", async () => {
    let size = 0; const r = await left((h, plan) => { size = planWireSize(plan, h.creator.publicKey); return h.put(plan); });
    expect(r.said).toBe("ready"); expect(r.paid).toBe(1_000n); expect(r.h.w.slot - r.m.lastOracleSlot).toBe(0n); expect(size).toBeLessThanOrEqual(MAX_TX_BYTES); expect(r.feed).not.toHaveBeenCalled();
    expect(r.h.w.send([startWindDown(r.h.fctx.lean.deployment.programs.percolator, { market: r.market })], []).ok).toBe(false);
  }, 60_000);
  it("the price stops between the look and the sending: nothing leaves the wallet", async () => {
    const r = await left((h, plan) => { h.w.warp(1_000n); return h.put(plan); }); expect(r.said).toBe(PRICE_GONE); expect(r.paid).toBe(0n);
  }, 60_000);
  it("the feed has stopped too: the server is asked to start it, and the launch goes on by itself when there is a price", async () => {
    const r = await left(undefined, true); expect(r.said).toBe("ready"); expect(r.paid).toBe(1_000n); expect(r.feed).toHaveBeenCalled(); expect(r.h.w.slot - r.m.lastOracleSlot).toBe(0n);
  }, 60_000);
  it.each([["a read that fails", () => { throw new Error("429"); }], ["an account of another program", (i: object) => ({ ...i, owner: PublicKey.default })]] as const)("%s is no price: the server is asked, and the launch goes on", async (_n, look) => {
    const r = await left(undefined, false, look); expect(r.said).toBe("ready"); expect(r.feed).toHaveBeenCalled();
  }, 60_000);
});
