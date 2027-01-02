// @vitest-environment node
/**
 * Review of pack B, round 4 (27 Dec), on the REAL programs. Two tabs of one browser that see the first price in the same moment pay for one market (they paid for two). And a stake in the insurance
 * fund that its creator took back before the opening: no market opens with an empty fund, and a new launch starts. (The world is packb3-money's.)
 */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parseInsPool } from "@percolator/lean";
import { launchTokenFlow, pendingLaunches, unfinishedHere } from "@/lib/engine/addons/token-launch";
import { OTHER_TAB, TAKEN } from "@/lib/engine/addons/token-launch/flow";
import { tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld } from "../engine/addons/real-world";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
const { launcher: L } = companions, STEPS = ["make the market's accounts", "create the market and its insurance fund", "set its price", "open the market"], HAS = 5_000n * U, LP = 1_000n * TU;
const people = async () => {
  const s = await realWorld(), { w, x, conn, ctx } = s, creator = Keypair.generate(), mint = ctx.lean.deployment.quoteMint; w.fund(creator.publicKey);
  const ata = getAssociatedTokenAddressSync(mint, creator.publicKey); w.send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata, creator.publicKey, mint), createTransferInstruction(w.tokenAccount(creator.publicKey, HAS), ata, creator.publicKey, HAS)], [creator]).must();
  const sent: string[] = [];
  const full = Object.assign(Object.create(conn), { getBalance: async () => 5_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: `${w.tokens(ata)}` } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }] });
  const c = { ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as Any, env = await tokenLaunchEnv(c);
  /** a transaction as it is, signed by `by`; the program's number when it is refused */
  const put = (ixs: Transaction["instructions"], by: Keypair[]): string => { w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: by[0]!.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...ixs); t.sign(...by); const r = w.sendSigned(t); return r.ok ? "ok" : `refused ${r.code ?? /InstructionError\(\d+, (\w+)/.exec(r.logs)?.[1]}`; };
  const feed = { status: "ready" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, priceUsd: null, flags: [] };
  const store = memoryLaunchStore(), hooks: { before?: (label: string) => void | Promise<void>; after?: (label: string) => void | Promise<void> } = {};
  const sender = async ({ plan }: Any) => { await hooks.before?.(plan.label); const r = put(plan.instructions, [creator, ...plan.signers]); if (r !== "ok") throw new Error(`Transaction failed: {"InstructionError":[0,{"Custom":${r.split(" ")[1]}}]}`); sent.push(plan.label); invalidateReads(); await hooks.after?.(plan.label); return `sig${sent.length}`; };
  const deps = (o: object = {}) => ({ ctx: c, wallet: { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t }, store, feed: async () => feed, sender, sleep: async () => {}, ...o }) as Any;
  const args = (resume?: string) => ({ mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...(resume ? { resume: new PublicKey(resume) } : {}) });
  const press = (o: { resume?: string; deps?: object } = {}) => { invalidateReads(); return launchTokenFlow(deps(o.deps), args(o.resume)).then((r) => ({ stage: r.state.stage as string, market: new PublicKey(r.market), record: r.record }), (e: Error) => ({ stage: e.message, market: null, record: null })); };
  const pool = (market: PublicKey) => L.deriveBufferPool(env.insuranceModule, market, env.cfg.bufCooldown, env.cfg.bufDelay)[0], shares = (market: PublicKey) => parseInsPool(w.data(pool(market))).totalShares;
  const notes = () => pendingLaunches(store, c.dep.launcher.cfg, creator.publicKey), left = () => { invalidateReads(); return unfinishedHere({ ctx: c, store, creator: creator.publicKey }); };
  return { w, x, c, creator, sent, store, hooks, deps, press, shares, notes, left, usdc: () => w.tokens(ata) as bigint };
};
type P = Awaited<ReturnType<typeof people>>;
afterEach(() => { invalidateReads(); });
const stopAt = (p: P, i: number, why = "User rejected the request.") => { p.hooks.before = (l) => { if (l === STEPS[i]) { p.hooks.before = undefined; throw new Error(why); } }; };
const clock = () => { let t = 1_000_000; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
const alive = (p: P) => { for (let i = 0; i < 6; i++) p.w.tick(p.x, 100n * U + 37n); invalidateReads(); };
import * as BUF from "@/lib/engine/addons/buffer";

const MINT = () => Keypair.generate().publicKey.toBase58();
const launch = (p: P, mint: string, o: object = {}) => launchTokenFlow(p.deps({ ...clock(), ...o }), { mint, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER } }).then((r) => r.state.stage as string, (e: Error) => e.message);
const markets = (p: P) => p.sent.filter((x) => x === STEPS[1]).length;
describe.skipIf(!SDK)("F3: two tabs of one browser", () => {
  it("both see the price at once: one of them makes the market, the other says so and pays nothing", async () => {
    const p = await people(), mint = MINT(), usual = p.deps().feed; let here = 0, open!: () => void; const gate = new Promise<void>((r) => { open = r; });
    const feed = async (m: string, quote: boolean) => { if (!quote) { if (++here === 2) open(); await gate; } return usual(m, quote); }, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const said = await Promise.all([1, 2].map(() => launch(p, mint, { feed, now: Date.now, sleep: wait })));
    expect(markets(p)).toBe(1); expect(HAS - p.usdc()).toBe(LP + DEFAULT_BUFFER); expect(said.filter((x) => x === "ready")).toHaveLength(1); expect(said.find((x) => x !== "ready")).toBe(OTHER_TAB);
  }, 60_000);
});
describe.skipIf(!SDK)("a stake that was taken back before the opening", () => {
  const { readBuffers, planBufferAsk, planBufferTake } = BUF;
  const takeBack = async (p: P, market: string) => {
    const mine = async () => { invalidateReads(); return (await readBuffers(p.c, p.creator.publicKey)).find((b: Any) => b.pool.market.toBase58() === market)! as Any; }, s = await mine(), at = { receipt: s.address, owner: p.creator.publicKey } as Any;
    const send = async (pl: Any) => { p.w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: p.creator.publicKey, recentBlockhash: p.w.svm.latestBlockhash() }).add(...pl.instructions); t.sign(p.creator, ...pl.signers); expect(p.w.sendSigned(t).ok).toBe(true); };
    await send(await planBufferAsk(p.c, at)); p.w.warp(s.pool.withdrawDelaySlots + s.pool.cooldownSlots + 5n); const st = await mine(); await send(await planBufferTake(p.c, { ...at, receipt: st.address })); invalidateReads();
  };
  const taken = async (step: number) => { const p = await people(), mint = MINT(); stopAt(p, step); await launch(p, mint); const u = (await p.left())[0]!; await takeBack(p, u.launch.market); expect(HAS - p.usdc()).toBeLessThan(2_000n); /* the fund keeps a thousandth of a dollar */ alive(p); return { p, mint, had: p.usdc(), record: u.launch.record, market: new PublicKey(u.launch.market) }; };
  it("before the opening: \"Finish launch\" would open it with an empty fund, so it is refused with a sentence and pays nothing, and a new launch opens", async () => {
    const { p, mint, had, record } = await taken(3), r = await p.press({ resume: record, deps: clock() }); expect(r.stage).toBe(TAKEN); expect(p.usdc()).toBe(had); alive(p);
    expect(await launch(p, mint)).toBe("ready"); expect(had - p.usdc()).toBe(LP + DEFAULT_BUFFER);
  }, 110_000);
  it("before the price: \"Finish launch\" puts the stake in again with the price, so the market never opens with an empty fund", async () => {
    const { p, had, record, market } = await taken(2), r = await p.press({ resume: record, deps: clock() }); expect(r.stage).toBe("ready"); expect(had - p.usdc()).toBe(LP + DEFAULT_BUFFER); expect(p.shares(market)).toBeGreaterThan(DEFAULT_BUFFER / 2n);
  }, 110_000);
});
