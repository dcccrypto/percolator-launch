// @vitest-environment node
/**
 * Review of pack B, round 3 (26 Dec), F3 and F7: the guard against a second market with the creator's money on the same token knew only this browser's notes, and looked once, before the
 * wait for the price. It reads the chain too now, and looks again right before the market is paid for. Real programs. (The world is gb-1's.)
 */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parseInsPool } from "@percolator/lean";
import { launchTokenFlow, pendingLaunches, unfinishedHere } from "@/lib/engine/addons/token-launch";
import * as flow from "@/lib/engine/addons/token-launch/flow";
import { tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { keepPending } from "@/lib/engine/addons/token-launch/state";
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

describe.skipIf(!SDK)("one market with the creator's money on a token", () => {
  const MINT = () => Keypair.generate().publicKey.toBase58();
  const launch = (p: P, mint: string, o: object = {}, extra: object = {}) => { invalidateReads(); return launchTokenFlow(p.deps({ ...clock(), ...o }), { mint, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...extra }).then((r) => r.state.stage as string, (e: Error) => e.message); };
  /** stopped with 200 USDC in: before the price (2) or before the opening (3) */
  const stopped = async (i: number) => { const p = await people(), mint = MINT(); stopAt(p, i); await launch(p, mint); const [u] = await p.left(); expect(u!.state.buffered).toBe(true); return { p, mint, u: u!.launch, had: p.usdc() }; };

  it("another browser, no price yet: told, nothing sent; saying yes on purpose goes on", async () => {
    const { p, mint, had } = await stopped(2), n = p.sent.length, store = memoryLaunchStore();
    expect(await launch(p, mint, { store })).toBe(flow.OPEN_UNTOLD); expect(p.sent).toHaveLength(n); expect(p.usdc()).toBe(had);
    expect(await launch(p, mint, { store }, { another: true })).toBe("ready"); expect(had - p.usdc()).toBe(LP + DEFAULT_BUFFER);
  }, 90_000);
  it("another browser, priced and not open: told that it is on this token; another token's feed is not held up", async () => {
    const { p, mint, had } = await stopped(3), n = p.sent.length;
    expect(await launch(p, mint, { store: memoryLaunchStore() })).toBe(flow.OPEN_ELSEWHERE); expect(p.sent).toHaveLength(n); expect(p.usdc()).toBe(had);
    const other = { ...(await p.deps().feed()), feed: Keypair.generate().publicKey.toBase58() };
    expect(await launch(p, MINT(), { store: memoryLaunchStore(), feed: async () => other })).toBe(flow.PRICE_LATE); // past the guard, waiting for that feed's price
  }, 90_000);
  it.each([["the same browser", true], ["another browser", false]])("a second tab of %s that was waiting for the price looks again before it pays", async (_n, same) => {
    const p = await people(), mint = MINT(), usual = p.deps().feed, theirs = same ? p.store : memoryLaunchStore(); let once = false;
    const r = await launch(p, mint, { store: theirs, feed: async (m: string, quote: boolean) => { if (!quote && !once) { once = true; stopAt(p, 2); await launch(p, mint); } return usual(m, quote); } });
    expect(r).toBe(same ? flow.NOT_FINISHED : flow.OPEN_UNTOLD); expect(HAS - p.usdc()).toBe(DEFAULT_BUFFER); expect(p.sent.filter((x) => x === STEPS[1])).toHaveLength(1);
  }, 90_000);
  it.each([["the same browser", true], ["another browser", false]])("a tab of %s that waited for the price while the other one launched AND opened", async (_n, same) => {
    const p = await people(), mint = MINT(), usual = p.deps().feed, theirs = same ? p.store : memoryLaunchStore(); let once = false, other = "";
    const r = await launch(p, mint, { store: theirs, feed: async (m: string, quote: boolean) => { if (!quote && !once) { once = true; other = await launch(p, mint); for (let i = 0; i < 6; i++) p.w.tick(p.x, 100n * U + 37n); } return usual(m, quote); } });
expect(other).toBe("ready"); expect(r).toBe(flow.JUST_OPENED); expect(HAS - p.usdc()).toBe(LP + DEFAULT_BUFFER); expect(p.sent).toHaveLength(4);
    expect(await launch(p, mint, { store: theirs })).toBe("ready"); expect(HAS - p.usdc()).toBe(2n * (LP + DEFAULT_BUFFER)); // told, and pressed again: that is a wish of its own
  }, 90_000);
  it("a list that cannot be read is not taken for none: nothing is paid", async () => {
    const p = await people(), broken = Object.assign(Object.create(p.c.conn), { getProgramAccounts: async () => { throw new Error("429"); } });
    expect(await launch(p, MINT(), { ctx: { ...p.c, conn: broken } })).toBe(flow.UNCHECKED); expect(p.sent).toEqual([]); expect(p.usdc()).toBe(HAS);
  }, 90_000);
  it.each([["the note of it still here", true], ["in another browser", false]])("an OPEN market is not an unfinished one (%s)", async (_n, noted) => {
    const { p, mint, u } = await stopped(3); expect((await p.press({ resume: u.record, deps: clock() })).stage).toBe("ready");
    if (noted) keepPending(p.store, p.c.dep.launcher.cfg, p.creator.publicKey, u);
    for (let i = 0; i < 6; i++) p.w.tick(p.x, 100n * U + 37n);
    expect(await launch(p, mint, noted ? {} : { store: memoryLaunchStore() })).toBe("ready"); expect(p.sent.filter((x) => x === STEPS[1])).toHaveLength(2);
  }, 90_000);
});
