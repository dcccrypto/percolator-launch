// @vitest-environment node
import { startWindDown } from "@percolator/lean";
/** Pack B, round 5, 5 to 7 (27 Dec), on the real programs: a stake that was withdrawn and put in again by Finish is in the market, and no sentence says otherwise; a tab that finishes a launch and one that starts
 *  the same token make one market; what is said when a launch's fate is not known, and when its market ended, is true. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parseInsPool } from "@percolator/lean";
import { launchTokenFlow, pendingLaunches, unfinishedHere } from "@/lib/engine/addons/token-launch";
import { GO_ON_MADE, OPEN_ELSEWHERE, OTHER_FIRST, OTHER_TAB, SECOND_BY_FINISH, TAKEN, UNTOLD_BY_FINISH, byFinish, UNKNOWN_FIRST, endedLine } from "@/lib/engine/addons/token-launch/flow";
import { tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { keepAsking } from "@/lib/engine/addons/token-launch/state";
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
const launch = (p: P, mint: string, o: object = {}, extra: object = {}) => { invalidateReads(); return launchTokenFlow(p.deps({ ...clock(), ...o }), { mint, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...extra }).then((r) => r.state.stage as string, (e: Error) => e.message); };
const markets = (p: P) => p.sent.filter((x) => x === STEPS[1]).length;
const { readBuffers, planBufferAsk, planBufferTake } = BUF;
const mineOf = async (p: P, market: string) => { invalidateReads(); return (await readBuffers(p.c, p.creator.publicKey)).find((b: Any) => b.pool.market.toBase58() === market) as Any; };
const takeBack = async (p: P, market: string) => {
  const s = await mineOf(p, market), at = { receipt: s.address, owner: p.creator.publicKey } as Any;
  const send = async (pl: Any) => { p.w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: p.creator.publicKey, recentBlockhash: p.w.svm.latestBlockhash() }).add(...pl.instructions); t.sign(p.creator, ...pl.signers); expect(p.w.sendSigned(t).ok).toBe(true); };
  await send(await planBufferAsk(p.c, at)); p.w.warp(s.pool.withdrawDelaySlots + s.pool.cooldownSlots + 5n); const st = await mineOf(p, market); await send(await planBufferTake(p.c, { ...at, receipt: st.address })); invalidateReads();
};
afterEach(() => { vi.unstubAllGlobals(); });
describe.skipIf(!SDK)("pack B, round 5", () => {
  it("5: stake withdrawn before the price, put in again by Finish, stopped again: the next Finish opens the market", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 2); await launch(p, mint); const u = (await p.left())[0]!, rec = u.launch.record, mk = u.launch.market;
    await takeBack(p, mk); alive(p); stopAt(p, 3); await p.press({ resume: rec, deps: clock() }); expect((await mineOf(p, mk)).receipt?.shares ?? 1n).toBeGreaterThan(0n);
    alive(p); const r = await p.press({ resume: rec, deps: clock() }); expect(r.stage).not.toBe(TAKEN); expect(r.stage).toBe("ready"); expect(p.shares(new PublicKey(mk))).toBeGreaterThan(1_000_000n);
  }, 110_000);
  it("6: one tab finishes a launch whose accounts are there while another launches the token: one market", async () => {
    const p = await people(), mint = MINT(), c = clock(); stopAt(p, 1); await launch(p, mint, c); const u = (await p.left())[0]!; let b = "";
    p.hooks.before = async (l) => { if (l === STEPS[1]) { p.hooks.before = undefined; b = await launch(p, mint, c); } };
    const a = await launch(p, mint, c, { resume: new PublicKey(u.launch.record) }); expect(a).toBe("ready"); expect(b).toBe(OTHER_TAB); expect(markets(p)).toBe(1);
  }, 110_000);
  it("6: the tab that finishes waits for its price, and another launches and opens the token meanwhile: one market", async () => {
    const p = await people(), mint = MINT(), c = clock(); stopAt(p, 1); await launch(p, mint, c); const u = (await p.left())[0]!, good = await p.deps().feed(); let calls = 0, b = "";
    const feed = async () => { if (++calls === 2) b = await launch(p, mint, c); return good; };
    const a = await launch(p, mint, { ...c, feed }, { resume: new PublicKey(u.launch.record) }); expect(calls).toBeGreaterThan(1); expect(b).toBe("ready"); expect(a).not.toBe("ready"); expect(markets(p)).toBe(1);
  }, 110_000);
  it("7: the rent was paid in this press, and the launch's own fate is not known: both are said", async () => {
    const p = await people(), good = await p.deps().feed(); let paid = false; const base = p.deps().sender;
    const feed = async () => paid ? good : { ...good, status: "unfunded", lamports: 500_000 };
    const sender = async (q: Any) => { if (q.plan.label === "pay for the price feed") { paid = true; return "sig"; } if (q.plan.label === STEPS[0]) throw new Error("Confirmation timeout: the transaction may still land."); return base(q); };
    const said = await launch(p, MINT(), { feed, sender }); expect(said).toBe(`${UNKNOWN_FIRST} The price feed's rent is paid.`); expect(said).not.toMatch(/nothing new was sent/i);
  }, 60_000);
  it("7: stake withdrawn and the market ended meanwhile: no stake of this wallet is named", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 3); await launch(p, mint); const u = (await p.left())[0]!, mk = new PublicKey(u.launch.market); await takeBack(p, u.launch.market); const env = await tokenLaunchEnv(p.c);
    p.w.warp((p.w.market(mk).maxStaleness as bigint) + 10n); p.w.send([startWindDown(env.percolator, { market: mk })]).must();
    expect((await p.press({ resume: u.launch.record, deps: clock() })).stage).toBe(endedLine()); expect((await mineOf(p, u.launch.market))?.receipt?.shares ?? 0n).toBe(0n);
  }, 110_000);
  // council D of 27 Dec, 3: the launch in the other browser has its stake in and no price, so nobody can say of which token it is
  it("a launch with only its accounts, while another browser has one of another token with its stake in: that is said once, and the next press goes on", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 2); await launch(p, MINT(), { store: memoryLaunchStore() }); stopAt(p, 1); await launch(p, mint, clock(), { another: true }); const u = (await p.left())[0]!; expect(u.state.stage).toBe("made");
    const resume = new PublicKey(u.launch.record); alive(p); expect(await launch(p, mint, clock(), { resume })).toBe(UNTOLD_BY_FINISH); alive(p); expect(await launch(p, mint, clock(), { resume, another: true })).toBe("ready");
  }, 110_000);
  // council D of 27 Dec, round 7, 2
  it("the other browser's one is of the same token and stopped before its price: Finish launch here pays nothing without a word, before or behind the wait for the price", async () => {
    const p = await people(), mint = MINT(), two = memoryLaunchStore(); stopAt(p, 1); await launch(p, mint); const resume = new PublicKey((await p.left())[0]!.launch.record), good = await p.deps().feed(); let calls = 0;
    const feed = async () => { if (++calls === 2) { stopAt(p, 2); await launch(p, mint, { store: two }); } return good; }; // in the other browser, while this one waits for its price
    alive(p); expect(await launch(p, mint, { ...clock(), feed }, { resume })).toBe(UNTOLD_BY_FINISH); const had = p.usdc(), made = markets(p); expect([calls > 1, made, HAS - had]).toEqual([true, 1, DEFAULT_BUFFER]);
    alive(p); expect(await launch(p, mint, clock(), { resume })).toBe(UNTOLD_BY_FINISH); expect([p.usdc(), markets(p)]).toEqual([had, made]); alive(p); expect(await launch(p, mint, clock(), { resume, another: true })).toBe("ready"); expect(markets(p)).toBe(2);
  }, 110_000);
  it("the other browser's one had its stake taken out again: nothing of this wallet is in it, and Finish launch goes on at once", async () => {
    const p = await people(), two = memoryLaunchStore(); stopAt(p, 1); const mint = MINT(); await launch(p, mint); const u = (await p.left())[0]!; stopAt(p, 2); await launch(p, MINT(), { store: two }); invalidateReads();
    const b = (await unfinishedHere({ ctx: p.c, store: two, creator: p.creator.publicKey }))[0]!; await takeBack(p, b.launch.market); alive(p); expect(await launch(p, mint, clock(), { resume: new PublicKey(u.launch.record) })).toBe("ready");
  }, 110_000);
  it("the other browser's one is of the same token, its price is set: the first press says so by the button's own name, the next one is the yes", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 3); await launch(p, mint, { store: memoryLaunchStore() }); stopAt(p, 1); await launch(p, mint, clock(), { another: true }); const u = (await p.left())[0]!, resume = new PublicKey(u.launch.record); expect(u.state.stage).toBe("made");
    alive(p); const said = await launch(p, mint, clock(), { resume }); expect(said).toBe(byFinish(OPEN_ELSEWHERE)); expect(said).toMatch(/press Finish launch again\.$/); alive(p); expect(await launch(p, mint, clock(), { resume, another: true })).toBe("ready");
  }, 110_000);
  it("this browser has another one of the same token with the money in: it is said which one goes first, and it does", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 1); await launch(p, mint); const a = (await p.left())[0]!.launch.record; stopAt(p, 2); await launch(p, mint, clock(), { another: true });
    alive(p); expect(await launch(p, mint, clock(), { resume: new PublicKey(a) })).toBe(OTHER_FIRST); const b = (await p.left()).find((x) => x.launch.record !== a)!.launch.record;
    alive(p); expect(await launch(p, mint, clock(), { resume: new PublicKey(b) })).toBe("ready"); expect(markets(p)).toBe(1);
  }, 110_000);
  it("the token has been opened since: the finish of the older one, with its accounts only, is no second market without a word", async () => {
    const p = await people(), mint = MINT(); stopAt(p, 1); await launch(p, mint); const resume = new PublicKey((await p.left())[0]!.launch.record); alive(p); expect(await launch(p, mint, clock())).toBe("ready"); const had = p.usdc();
    alive(p); expect(await launch(p, mint, clock(), { resume })).toBe(SECOND_BY_FINISH); expect(p.usdc()).toBe(had); expect(markets(p)).toBe(1); alive(p); expect(await launch(p, mint, clock(), { resume, another: true })).toBe("ready"); expect(markets(p)).toBe(2);
  }, 110_000);
  // outside attack of 27 Dec: the yes to a second market went past the launch with the money in, and a third one was opened
  it("a market is open, another launch of the token has its money in, a third has only its accounts: finishing that one names the one with the money, however often it is pressed", async () => {
    const p = await people(), mint = MINT(); expect(await launch(p, mint)).toBe("ready"); alive(p); stopAt(p, 2); await launch(p, mint, clock(), { another: true }); const a = (await p.left())[0]!.launch.record; alive(p); stopAt(p, 1); await launch(p, mint, clock(), { another: true });
    const b = (await p.left()).find((x) => x.launch.record !== a)!, had = p.usdc(), made = markets(p); expect(b.state.stage).toBe("made"); for (const yes of [{}, { another: true }, {}]) { alive(p); expect(await launch(p, mint, clock(), { resume: new PublicKey(b.launch.record), ...yes })).toBe(OTHER_FIRST); } expect(p.usdc()).toBe(had); expect(markets(p)).toBe(made);
  }, 110_000);
  it("the yes to a second market was given, and before it is pressed another tab puts the money into another launch: that one is named, and nothing is paid", async () => {
    const p = await people(), mint = MINT(); expect(await launch(p, mint)).toBe("ready"); alive(p); stopAt(p, 1); await launch(p, mint, clock(), { another: true }); const resume = new PublicKey((await p.left())[0]!.launch.record); alive(p); expect(await launch(p, mint, clock(), { resume })).toBe(SECOND_BY_FINISH);
    alive(p); stopAt(p, 2); await launch(p, mint, clock(), { another: true }); const had = p.usdc(), made = markets(p); alive(p); expect(await launch(p, mint, clock(), { resume, another: true })).toBe(OTHER_FIRST); expect(p.usdc()).toBe(had); expect(markets(p)).toBe(made);
  }, 110_000);
  it("stopped while another tab's wallet is asked for the rent: a finish is not told to press Launch", async () => {
    const p = await people(), mint = MINT(), c = clock(); stopAt(p, 1); await launch(p, mint, c); const resume = new PublicKey((await p.left())[0]!.launch.record), good = await p.deps().feed(); keepAsking(p.store, new PublicKey(good.feed), c.now()); alive(p);
    expect(await launch(p, mint, { ...c, stopped: () => true, feed: async () => ({ ...good, status: "unfunded", lamports: 500_000 }) }, { resume })).toBe(`Stopped. ${GO_ON_MADE}`);
  }, 110_000);
});
