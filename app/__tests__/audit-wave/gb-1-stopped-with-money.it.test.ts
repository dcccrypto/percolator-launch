// @vitest-environment node
/**
 * gb-1 (review B, round 2): a launch whose market and 200 USDC loss buffer were in, and price servers that were silent. "Finish launch" said "no market was made: press Launch again", and
 * whoever did paid 1,200 USDC for a second market. Whatever stops a launch now, the sentence says what is on the chain; and a second market on a token is made only by somebody who was told.
 * Real programs. (The world and the first row are the reviewer's.)
 */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, parseInsPool } from "@percolator/lean";
import { launchTokenFlow, pendingLaunches, unfinishedHere } from "@/lib/engine/addons/token-launch";
import { forgetLaunch, GO_ON_BUFFERED, GO_ON_MADE, NOT_FINISHED, REFUSED_BUFFERED, REFUSED_MADE } from "@/lib/engine/addons/token-launch/flow";
import { tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { invalidateReads } from "@/lib/engine/poll";
import { BusyError } from "@/lib/feeds/client";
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

describe.skipIf(!SDK)("a stopped launch that has money in it", () => {
  /** stopped in front of the price step: market and buffer are in */
  const stopped = async () => { const p = await people(); stopAt(p, 2); await p.press(); const [u] = await p.left(); expect(u!.state).toMatchObject({ stage: "market", buffered: true }); return { p, u: u!, record: u!.launch.record, had: p.usdc() }; };
  const token = (p: P, mint: string, o: object = {}) => launchTokenFlow(p.deps(o), { mint, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER } }).then((r) => ({ stage: r.state.stage as string }), (e: Error) => ({ stage: e.message }));

  it("silent price servers: it says that the market is there, and Finish launch opens that one", async () => {
    const { p, u, record, had } = await stopped(); p.w.warp(400n); const r = await p.press({ resume: record, deps: clock() });
    expect(r.stage).toBe(`No agreed price yet. ${GO_ON_BUFFERED}`); expect(r.stage).toContain("This press put no USDC in the vault."); expect(p.usdc()).toBe(had);
    alive(p); expect(await p.press({ resume: record, deps: clock() })).toMatchObject({ stage: "ready", record }); expect(had - p.usdc()).toBe(LP); expect(p.shares(new PublicKey(u.launch.market))).toBeGreaterThan(0n);
  }, 60_000);
  it("the page is left in the wait: the same", async () => {
    const { p, record } = await stopped(); p.w.warp(400n);
    expect((await p.press({ resume: record, deps: { ...clock(), stopped: () => true } })).stage).toBe(`Stopped. ${GO_ON_BUFFERED}`);
  }, 60_000);
  it("a server that is busy, off or has no room this hour: the same", async () => {
    const { p, record, had } = await stopped();
    for (const e of [new BusyError("Too many requests."), new Error("Many price feeds are being created right now, and this hour's are used up.")]) {
      const { stage } = await p.press({ resume: record, deps: { ...clock(), feed: async () => { throw e; } } }); expect(stage).toBe(`${e.message} ${GO_ON_BUFFERED}`); expect(stage).toContain("This press put no USDC in the vault."); expect(p.usdc()).toBe(had);
    }
  }, 60_000);
  it("the token no longer passes: the refusal says where the buffer is and how it comes back", async () => {
    const { p, record, had } = await stopped(), no = "This token's pools hold $4,000.";
    expect((await p.press({ resume: record, deps: { feed: async () => ({ status: "refused", reasons: [no] }) } })).stage).toBe(`${no} ${REFUSED_BUFFERED}`); expect(p.usdc()).toBe(had); expect(p.notes()).toHaveLength(1);
  }, 60_000);
  it("only its accounts are there: no word of a buffer, and none of a new launch", async () => {
    const p = await people(); stopAt(p, 1); await p.press(); const [u] = await p.left(); expect(u!.state.stage).toBe("made"); p.w.warp(400n); const record = u!.launch.record;
    expect((await p.press({ resume: record, deps: clock() })).stage).toBe(`No agreed price yet. ${GO_ON_MADE}`);
    expect((await p.press({ resume: record, deps: { feed: async () => ({ status: "refused", reasons: ["No."] }) } })).stage).toBe(`No. ${REFUSED_MADE}`);
    alive(p); expect((await token(p, u!.launch.mint, clock())).stage).toBe("ready"); // no money of theirs is in the first one: Launch is free to make another
  }, 60_000);
  it("the deposit into the buffer names the least it takes: every share but the program's own", async () => {
    const p = await people(); let least = 0n; const usual = p.deps().sender; await p.press({ deps: { sender: async (x: Any) => { if (x.plan.label === STEPS[1]) least = x.plan.instructions[2].data.readBigUInt64LE(9); return usual(x); } } });
    expect(least).toBe(DEFAULT_BUFFER - 1_000n);
  }, 60_000);
  it("Launch on the same token makes no second market, unless its creator was told of the first", async () => {
    const { p, u, had } = await stopped(), n = p.sent.length;
    expect((await token(p, u.launch.mint)).stage).toBe(NOT_FINISHED); expect(p.sent).toHaveLength(n); expect(p.usdc()).toBe(had); expect(p.notes()).toHaveLength(1);
    expect((await token(p, Keypair.generate().publicKey.toBase58(), clock())).stage).toBe("ready"); expect(had - p.usdc()).toBe(LP + DEFAULT_BUFFER); // another token is another launch
    // the same one by somebody who read what the page says beside the button
    expect((await launchTokenFlow(p.deps(clock()), { mint: u.launch.mint, symbol: "TOK", another: true, choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER } })).state.stage).toBe("ready");
    expect(had - p.usdc()).toBe(2n * (LP + DEFAULT_BUFFER));
  }, 60_000);
});

/** aw13-app-1227: the note with the only key to the price step was looked for under the launcher config of today. After a new one "Finish launch" was gone, and every other launch was told to finish it first */
describe.skipIf(!SDK)("a launch that stopped before the deployment got a new launcher config", () => {
  /** the deployment as it is after runbook step 07: the same split with other times, at a new address; the one before it is `older` */
  const renew = (p: P) => {
    const old = p.c.dep.launcher.cfg as PublicKey, now = Keypair.generate().publicKey, data = Buffer.from(p.w.data(old)); data.writeBigUInt64LE(data.readBigUInt64LE(232) + 100n, 232);
    p.w.setData(now, p.c.dep.launcher.program, data); p.c.dep = { ...p.c.dep, launcher: { ...p.c.dep.launcher, cfg: now, older: [old] } }; invalidateReads();
    return { old, now, of: async (record: string) => String(L.parseMarketRecord((await p.c.conn.getAccountInfo(new PublicKey(record))).data).cfg), noted: () => [old, now].map((k) => pendingLaunches(p.store, k, p.creator.publicKey).length) };
  };
  it("its loss buffer is in: Finish launch is offered and opens that market; another token can be launched, the same one is not launched twice", async () => {
    const p = await people(); stopAt(p, 2); await p.press(); const [u] = await p.left(), record = u!.launch.record, had = p.usdc(), n = renew(p);
    expect(await p.left()).toMatchObject([{ launch: { record }, state: { stage: "market", buffered: true, cfg: n.old } }]);
    expect((await launchTokenFlow(p.deps(), { mint: u!.launch.mint, symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER } }).catch((e: Error) => e)).toString()).toContain(NOT_FINISHED); expect(p.usdc()).toBe(had);
    const other = await p.press(); expect(other.stage).toBe("ready"); expect(await n.of(other.record!)).toBe(String(n.now)); expect(had - p.usdc()).toBe(LP + DEFAULT_BUFFER);
    expect(await p.press({ resume: record })).toMatchObject({ stage: "ready", record }); expect(await n.of(record)).toBe(String(n.old)); expect(had - p.usdc()).toBe(2n * LP + DEFAULT_BUFFER);
    expect(n.noted()).toEqual([0, 0]); expect(await p.left()).toEqual([]);
  }, 60_000);
  it("only its accounts are there: they become a market under the new config, with its times", async () => {
    const p = await people(); stopAt(p, 1); await p.press(); const [u] = await p.left(), record = u!.launch.record, n = renew(p); expect(u!.state.stage).toBe("made");
    const r = await p.press({ resume: record }); expect(r).toMatchObject({ stage: "ready", record }); expect(await n.of(record)).toBe(String(n.now)); expect(n.noted()).toEqual([0, 0]);
    const cfg = (await tokenLaunchEnv(p.c)).cfg, env = p.c.lean.deployment.programs.insuranceModule; expect(p.w.exists(L.deriveBufferPool(env, r.market!, cfg.bufCooldown, cfg.bufDelay)[0])).toBe(true);
  }, 60_000);
  it("it can be cleared by hand", async () => {
    const p = await people(); stopAt(p, 2); await p.press(); const [u] = await p.left(), n = renew(p); expect(n.noted()).toEqual([1, 0]);
    forgetLaunch({ ctx: p.c, store: p.store, creator: p.creator.publicKey }, u!.launch.record); expect(n.noted()).toEqual([0, 0]);
  }, 60_000);
  it("the token service says nothing about the token: a market that is made already needs only its running feed", async () => {
    const p = await people(); stopAt(p, 2); await p.press(); const [u] = await p.left(), asks: boolean[] = [], usual = p.deps().feed;
    const feed = async (m: string, quote: boolean) => { asks.push(quote); if (!quote) throw new BusyError("This token cannot be checked right now. Try again shortly."); return usual(m, quote); };
    expect((await p.press({ deps: { feed, ...clock() } })).stage).toContain("cannot be checked right now"); // a new launch waits for it, and stops before anything is paid
    asks.length = 0; expect(await p.press({ resume: u!.launch.record, deps: { feed } })).toMatchObject({ stage: "ready" }); expect(asks).toEqual([true]);
  }, 60_000);
});
