// @vitest-environment node
/**
 * A creator's opening stake in its lock, through the app's own launch, list and withdrawal, on the REAL programs with opening_stake.so (percolator-lean companions) beside them.
 *   LEAN_SDK=<percolator-sdk/lean> LEAN_ELF_DIR=<dir> LEAN_ADDON_ELF_DIR=<dir> LEAN_ORDERS_ELF_DIR=<dir> LEAN_LOCK_ELF=<opening_stake.so> npx vitest run __tests__/engine/addons/stake-lock.it.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createApproveInstruction, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, PORTFOLIO_SIZE, companions, initPortfolio, parseMarket, parseModuleInsReceipt, resolveMarket, startWindDown } from "@percolator/lean";
import { SDK, U, inFourParts, liquidityShare, realWorld } from "./real-world";
import { getTransactionDecoder } from "@solana/kit";
const net = vi.hoisted(() => ({ broadcast: null as null | ((tx: unknown) => string), feeds: null as unknown }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), broadcastSignedTx: async (_c: unknown, tx: unknown) => net.broadcast!(tx) }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), feedsFor: async () => net.feeds }));
import { DEFAULT_BUFFER, U as TU, launchTokenFlow, readTokenLaunch, pendingLaunches, unfinishedHere } from "@/lib/engine/addons/token-launch";
import { ELSEWHERE_BUFFERED, ENDED_BUFFERED, LockAsk, OPEN_UNTOLD, askNoLock, inLock } from "@/lib/engine/addons/token-launch/flow";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { publicHeld, stakeLockOf } from "@/lib/engine/addons/launcher/lock";
import { launchKeys } from "@/lib/engine/addons/token-launch/state";
import { PROGRAM_LOADER, STAKE_LOCK_BUILD, programDataOf, newSharesThere, stakeLockThere } from "@/lib/engine/addons/views/programs-now";
import { NOTICE_SECS, noticeIx } from "@/lib/engine/addons/views/lock";
import { heldInLock } from "@/lib/engine/addons/views/opening-stake";
import { LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bufferState, planBufferAdd, planBufferAsk, planLockedAsk, planLockedTake, readBuffers } from "@/lib/engine/addons/buffer";
import { readTogether } from "@/lib/engine/addons/taken";
import { MAX_TX_BYTES, planWireSize } from "@/lib/engine/addons/views/enable";
import { readMarketItems, visibleItems } from "@/lib/engine/addons/views/read";
import { planStakeEnd, stakeEndStillPriced } from "@/lib/engine/addons/seat/plans";
import { endSlots } from "@/lib/engine/addons/seat/way-out";
import { invalidateReads } from "@/lib/engine/poll";

const RC = companions.riskController;
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
const ELF = process.env.LEAN_LOCK_ELF, LOCKER = Keypair.generate().publicKey, HAS = 5_000n * U, LP = 1_000n * TU, DEAD = 1_000n;
const ACCOUNTS = "make the market's accounts", AGAIN = "get your stake ready to be locked", MARKET = "create the market and its insurance fund", PRICE = "set its price", OPEN = "open the market", STAKE = "put your stake into the insurance fund", BOTH = "set its price and insurance fund";
const HELD = { at: "locked", end: null, amount: DEFAULT_BUFFER }, FREE = { ...HELD, at: "free" };
/** what a node says of a program's data account: LiteSVM keeps none */
const programData = (elf: Buffer) => { const b = Buffer.concat([Buffer.alloc(45), elf]); b.writeUInt32LE(3, 0); b.writeBigUInt64LE(BigInt(++deploys), 4); return b; }; let deploys = 0;
async function creatorOf() {
  const s = await inFourParts(() => realWorld()), { w, x, conn, ctx } = s, creator = Keypair.generate(), me = creator.publicKey, mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, me); w.fund(me);
  expect(liquidityShare(s)).toBe(4_800n); // the split of devnet's launches
  w.svm.addProgramFromFile(LOCKER.toBase58(), ELF);
  w.send([createAssociatedTokenAccountIdempotentInstruction(me, ata, me, mint), createTransferInstruction(w.tokenAccount(me, HAS), ata, me, HAS)], [creator]).must();
  const full: Any = Object.assign(Object.create(conn), { getBalance: async () => 5_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: `${w.tokens(ata)}` } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
    _rpcRequest: async (_m: string, [key, o]: [string, { dataSlice?: { offset: number; length: number } }]) => { const b = key === programDataOf(LOCKER).toBase58() ? node.lock : key === programDataOf(ctx.dep.risk!.program).toBase58() ? Buffer.alloc(193_461) : key === programDataOf(ctx.dep.launcher!.program).toBase58() ? node.launcher : null, { offset: at, length: n } = o.dataSlice ?? { offset: 0, length: b?.length ?? 0 }; return { result: { value: b && { owner: PROGRAM_LOADER.toBase58(), space: b.length, data: [b.subarray(at, at + n).toString("base64"), "base64"] } } }; } }), node = { lock: programData(readFileSync(ELF!)), launcher: programData(readFileSync(join(process.env.LEAN_ORDERS_ELF_DIR!, "launcher.so"))) };
  net.feeds = { program: w.addons.pushFeed.toBase58(), set: w.set.publicKey.toBase58(), feeds: [{ feed: x.source.toBase58(), mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", displaySymbol: "TOK", unitExp: 0, tier: "new", flags: [] }] };
  /** the same chain with and without the lock in the manifest */
  const on = (openingStake?: object): Any => ({ ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey }, ...(openingStake ? { openingStake } : {}) } });
  const c = on({ program: LOCKER }), plain = on(), store = memoryLaunchStore(), sent: string[] = [], sizes: Record<string, number> = {}, hooks: { before?: (label: string, plan: Any) => void } = {};
  const put = (ixs: TransactionInstruction[], by: Keypair[]): string => { w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: by[0]!.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...ixs); t.sign(...by); const r = w.sendSigned(t); invalidateReads(); return r.ok ? "ok" : `refused ${r.code}`; };
  const sender = async ({ plan }: Any) => { hooks.before?.(plan.label, plan); sizes[plan.label] = planWireSize(plan, me); const r = put(plan.instructions, [creator, ...plan.signers]); if (r !== "ok") throw new Error(`Transaction failed: {"InstructionError":[0,{"Custom":${r.split(" ")[1]}}]}`); sent.push(plan.label); return `sig${sent.length}`; };
  const feed = { status: "ready" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, priceUsd: null, flags: [] };
  const press = (o: { ctx?: Any; resume?: string; deps?: object; /** the yes to the question */ plainOk?: Any } = {}): Promise<Any> => { invalidateReads(); return launchTokenFlow({ ctx: o.ctx ?? c, wallet: { publicKey: me, signTransaction: async (t: Transaction) => t }, store, feed: async () => feed, sender, sleep: async () => {}, ...o.deps } as Any,
    { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", /* a page of a deployment without the lock does not say it */ ...(o.ctx === plain ? {} : { stakeLocked: true }), choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...(o.resume ? { resume: new PublicKey(o.resume) } : {}), ...(o.plainOk ? { plainOk: o.plainOk } : {}) }).then((r) => ({ said: r.state.stage as string, market: new PublicKey(r.market) as PublicKey | null, plain: !!r.plainStake }), (e: Error) => ({ said: e.message, market: null, plain: false, ...(e instanceof LockAsk ? { ask: e } : {}) })); };
  const stopBefore = (label: string) => { hooks.before = (l) => { if (l === label) { hooks.before = undefined; throw new Error("User rejected the request."); } }; };
  const left = async () => { invalidateReads(); return unfinishedHere({ ctx: c, store, creator: me }); }, stakes = async (market: PublicKey, ctx1 = c) => { invalidateReads(); return (await readBuffers(ctx1, me)).filter((b) => b.pool.market.equals(market)); };
  const end = (market: PublicKey) => { w.warp((w.market(market).maxStaleness as bigint) + 10n); w.send([startWindDown(w.programs.percolator, { market })]).must(); }, settle = (market: PublicKey) => { w.send([resolveMarket(w.programs.percolator, { market })]).must(); invalidateReads(); };
  const sendPlan = async (p: Promise<Any>) => { const plan = await p; return put(plan.instructions, [creator, ...plan.signers]); };
  expect(await newSharesThere(c)).toBe(true); // the page knows which Launcher is there, as on devnet
  return { w, x, feed, creator, me, ata, mint, on, c, plain, store, sent, sizes, hooks, node, put, press, stopBefore, left, stakes, end, settle, sendPlan, usdc: () => w.tokens(ata) as bigint };
}
type S = Awaited<ReturnType<typeof creatorOf>>;
/** the market in the list of somebody who has nothing in it */
const seen = async (s: S, market: PublicKey, openingStake?: object) => { invalidateReads(); const items = await readMarketItems(s.on(openingStake), null), it = items.find((m) => m.address.equals(market))!; return { unlocked: !!it.unlocked, listed: visibleItems(items, null).some((m) => m.address.equals(market)) }; };
/** the same chain through a node that gives nothing at the address of the creator's settings; `listFails`: and does not answer for the list of the controller's accounts */
const mute = (s: S, market: PublicKey, listFails = false): Any => {
  const cfg = RC.deriveRiskCfg(s.c.dep.risk.program, market, s.me)[0], of = (k: PublicKey) => k.equals(cfg), conn = s.c.conn;
  return { ...s.c, conn: Object.assign(Object.create(conn), {
    getAccountInfo: async (k: PublicKey, o?: unknown) => (of(k) ? null : conn.getAccountInfo(k, o)),
    getMultipleAccountsInfo: async (ks: PublicKey[], o?: unknown) => (await conn.getMultipleAccountsInfo(ks, o)).map((a: Any, i: number) => (of(ks[i]!) ? null : a)),
    ...(listFails ? { getProgramAccounts: async (program: PublicKey, o: Any) => { if (o?.filters?.some((f: Any) => f.dataSize === PORTFOLIO_SIZE)) throw new Error("503"); return conn.getProgramAccounts(program, o); } } : {}),
  }) };
};
afterEach(() => { invalidateReads(); net.broadcast = null; net.feeds = null; });

describe.skipIf(!SDK || !ELF)("the opening stake in its lock", () => {
  it("a launch: the same four transactions, all of them fit, the lock owns the receipt, and nothing is left that may move the creator's money", async () => {
    const s = await creatorOf(), r = await s.press(); expect(r.said).toBe("ready"); expect(s.sent).toEqual([ACCOUNTS, MARKET, PRICE, OPEN]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
    process.stderr.write(`bytes with the heap, the limit and the price: ${JSON.stringify(s.sizes)}\n`); expect(Math.max(...Object.values(s.sizes))).toBeLessThanOrEqual(MAX_TX_BYTES);
    const [stake, ...more] = await s.stakes(r.market!); expect(more).toEqual([]); expect(stake!.lock).toEqual(HELD); expect(stake!.worth).toBeGreaterThanOrEqual(DEFAULT_BUFFER - DEAD);
    expect(parseModuleInsReceipt(s.w.data(stake!.address)).owner.equals(stakeLockOf(LOCKER, r.market!, s.me))).toBe(true); expect(await s.stakes(r.market!, s.plain)).toEqual([]); // the wallet itself owns none
    const token = s.w.data(s.ata) as Buffer; expect(token.readUInt32LE(72)).toBe(0); // no delegate
  }, 60_000);
  it("while the market runs and while it winds down it cannot leave; what was added later can; once it is resolved the creator gets it, and once", async () => {
    const s = await creatorOf(), market = (await s.press()).market!, [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me };
    expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("refused 1400"); await expect(planBufferAsk(s.c, at)).rejects.toThrow(/belongs to/);
    expect(await s.sendPlan(planBufferAdd(s.c, { market, owner: s.me, amount: 100n * U }))).toBe("ok"); const both = await s.stakes(market); expect(both).toHaveLength(2); const added = both.find((b) => !b.lock)!; expect(added.worth).toBeGreaterThanOrEqual(99n * U);
    expect(await s.sendPlan(planBufferAsk(s.c, { receipt: added.address, owner: s.me }))).toBe("ok");
    s.end(market); expect((await s.stakes(market)).find((b) => b.lock)!.lock).toMatchObject(HELD); expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("refused 1400");
    s.settle(market); expect((await s.stakes(market)).find((b) => b.lock)!.lock).toEqual(FREE);
    expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); await expect(planLockedTake(s.c, at)).rejects.toThrow(/opens in/);
    s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); const ready = (await s.stakes(market)).find((b) => b.lock)!, st = bufferState(ready); expect(st.at).toBe("ready"); const pays = st.at === "ready" ? st.pays : 0n, had = s.usdc();
    /** the wallet and the stake in one answer */ const inOne = async () => { invalidateReads(); const r = ready.address.toBase58(), t = await readTogether(s.c, s.me, [r]); return [t.wallet, t.shares.get(r)]; }; expect(await inOne()).toEqual([had, ready.receipt.shares]); expect(ready.receipt.shares).toBeGreaterThan(0n);
    await expect(planLockedTake(s.c, { ...at, shown: pays * 2n })).rejects.toThrow(/Nothing was sent/); expect(await s.sendPlan(planLockedTake(s.c, { ...at, shown: pays }))).toBe("ok"); expect(s.usdc() - had).toBe(pays); expect(pays).toBeGreaterThanOrEqual(DEFAULT_BUFFER - DEAD); expect(await inOne()).toEqual([had + pays, 0n]);
    expect((await s.stakes(market)).filter((b) => b.lock)).toEqual([]); await expect(planLockedTake(s.c, at)).rejects.toThrow();
  }, 60_000);
  it("resolved, with fees that came in after the ask: the take pays them out in front, and the lock gives the creator the full part, over what the request named", async () => {
    const s = await creatorOf();
    const market = (await s.press()).market!, [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me };
    s.end(market); s.settle(market); expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n);
    const most = (await s.stakes(market))[0]!.worth; // what the request named: nothing waits yet
    // fees of traders that wait in the market, and the money for them in the dex's vault
    const d = s.w.data(market) as Buffer, v = s.w.data(s.w.vault) as Buffer, fees = 100n * U, more = fees - d.readBigUInt64LE(MktOff.rewardAccrued);
    v.writeBigUInt64LE(v.readBigUInt64LE(64) + more, 64); d.writeBigUInt64LE(fees, MktOff.rewardAccrued); s.w.setData(market, s.w.programs.percolator, d); s.w.setData(s.w.vault, TOKEN_PROGRAM_ID, v); invalidateReads();
    const st = bufferState((await s.stakes(market))[0]!), had = s.usdc(); expect(st.at).toBe("ready");
    const plan = await planLockedTake(s.c, { ...at, shown: st.at === "ready" ? st.pays : 0n });
    if (plan.first) { expect(await s.sendPlan(Promise.resolve(plan.first))).toBe("ok"); invalidateReads(); expect(await s.sendPlan(planLockedTake(s.c, at, true))).toBe("ok"); }
    else expect(await s.sendPlan(Promise.resolve(plan))).toBe("ok");
    expect(s.w.market(market).rewardAccrued).toBe(0n); expect(s.usdc() - had).toBeGreaterThan(most);
  }, 60_000);
  it("the list: without the slot nothing changes; from the slot on a market needs its creator's lock, with enough in it, on our own programs; one made before the slot does not", async () => {
    const s = await creatorOf(), locked = (await s.press()).market!, bare = (await s.press({ ctx: s.plain, deps: { store: memoryLaunchStore() } })).market!, rule = { program: LOCKER, fromSlot: 0n }, yes = { unlocked: false, listed: true }, no = { unlocked: true, listed: false };
    for (const m of [locked, bare]) { expect(await seen(s, m)).toEqual(yes); expect(await seen(s, m, { program: LOCKER })).toEqual(yes); expect(await seen(s, m, { program: LOCKER, fromSlot: (s.w.slot as bigint) + 1n })).toEqual(yes); }
    expect(await seen(s, locked, rule)).toEqual(yes); expect(await seen(s, bare, rule)).toEqual(no); expect(await seen(s, locked, { ...rule, program: Keypair.generate().publicKey })).toEqual(no);
    const at = stakeLockOf(LOCKER, locked, s.me), was = Buffer.from(s.w.data(at)), change = async (f: (b: Buffer) => void) => { const b = Buffer.from(was); f(b); s.w.setData(at, LOCKER, b); const r = await seen(s, locked, rule); s.w.setData(at, LOCKER, was); return r; };
    expect(await change((b) => b.writeBigUInt64LE(50n * TU, 208))).toEqual(yes); expect(await change((b) => b.writeBigUInt64LE(50n * TU - 1n, 208))).toEqual(no); // the least a launch here puts in
    for (const field of [8, 40, 72, 136, 168]) expect(await change((b) => Keypair.generate().publicKey.toBuffer().copy(b, field))).toEqual(no); // market, creator, pool, InsuranceModule, Core
    expect(await change((b) => b.writeBigUInt64LE(b.readBigUInt64LE(200) + 1n, 200))).toEqual(no); expect(await seen(s, locked, rule)).toEqual(yes); // a later market at this address
  }, 60_000);
  it("a launch that stopped with its accounts made goes on, and asks again only for what is not there any more: a lock for one begun without, the permission after the wallet gave one to somebody else", async () => {
    for (const before of ["with a lock", "without", "another permission"]) {
      const s = await creatorOf(); s.stopBefore(MARKET); expect((await s.press(before === "without" ? { ctx: s.plain } : {})).said).toMatch(/reject/i); const [u] = await s.left(); expect(u!.state.stage).toBe("made"); expect(s.usdc()).toBe(HAS);
      if (before === "another permission") expect(s.put([createApproveInstruction(s.ata, Keypair.generate().publicKey, s.me, 5n)], [s.creator])).toBe("ok");
      const r = await s.press({ resume: u!.launch.record }); expect(r.said).toBe("ready"); expect(s.sent).toEqual([ACCOUNTS, ...(before === "with a lock" ? [] : [AGAIN]), MARKET, PRICE, OPEN]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]);
    }
  }, 90_000);
  it("stopped between the last two of them, only the market is left to do, and it is paid once", async () => {
    const s = await creatorOf(); s.stopBefore(MARKET); await s.press({ ctx: s.plain }); const [u] = await s.left(); s.stopBefore(MARKET); expect((await s.press({ resume: u!.launch.record })).said).toMatch(/reject/i); expect(s.usdc()).toBe(HAS);
    expect((await s.press({ resume: u!.launch.record })).said).toBe("ready"); expect(s.sent).toEqual([ACCOUNTS, AGAIN, MARKET, PRICE, OPEN]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
  }, 60_000);
  it("a market that never got its price: every sentence says that the stake is locked, and it comes back once that market has ended", async () => {
    const s = await creatorOf(); s.stopBefore(PRICE); await s.press(); const [u] = await s.left(), record = new PublicKey(u!.launch.record), market = new PublicKey(u!.launch.market), other = { store: memoryLaunchStore() };
    expect(u!.state).toMatchObject({ stage: "market", buffered: true, locked: true }); expect(await readTokenLaunch(s.c, s.me, record)).toMatchObject({ stage: "market", buffered: true, locked: true }); // without the note's receipt too
    expect((await s.press({ resume: u!.launch.record, deps: other })).said).toBe(inLock(ELSEWHERE_BUFFERED)); expect((await s.press({ deps: other })).said).toBe(inLock(OPEN_UNTOLD)); expect(s.usdc()).toBe(HAS - DEFAULT_BUFFER);
    s.end(market); expect((await s.press({ resume: u!.launch.record })).said).toBe(inLock(ENDED_BUFFERED)); s.settle(market); const [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me };
    expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); invalidateReads(); expect(await s.sendPlan(planLockedTake(s.c, at))).toBe("ok"); expect(s.usdc()).toBe(HAS - DEAD);
  }, 60_000);
  it("a market that was never opened and that nobody is in: its creator ends and settles it in one step once the program takes that, and has the stake back", async () => {
    for (const stop of [PRICE, OPEN]) {
      const s = await creatorOf(); s.hooks.before = (l) => { if (l === PRICE) s.w.warp(2n); if (l === stop) { s.hooks.before = undefined; throw new Error("User rejected the request."); } }; await s.press(); const priced = stop === OPEN ? { priced: true } : {}, market = new PublicKey((await s.left())[0]!.launch.market), row = async () => (await s.stakes(market)).find((b) => b.lock)!, end = (wallet = s.me) => planStakeEnd(s.c, { market, wallet }), HELD_ = { ...HELD, noPool: true }, limit = s.w.market(market).maxStaleness as bigint;
      // an account that somebody else left at the settings' address, never made into settings, does not make it an opened market
      if (stop === OPEN) { s.w.setData(RC.deriveRiskCfg(s.c.dep.risk.program, market, s.me)[0], s.c.dep.risk.program, Buffer.alloc(RC.RC_CFG_SIZE)); invalidateReads(); }
      const first = await row(), wait = first.unopened!.endsIn!; expect(wait > 0n && wait <= limit + 1n).toBe(true); await expect(end()).rejects.toThrow(/can still get a price/);
      s.w.warp(wait - 1n); invalidateReads(); expect((await row()).lock!.ends).toBeUndefined(); expect((await row()).unopened).toEqual({ endsIn: 1n, ...priced }); await expect(end()).rejects.toThrow(/can still get a price/);
      s.w.warp(1n); invalidateReads(); expect((await row()).lock!.ends).toBe("end"); expect((await row()).unopened).toEqual(priced);
      await expect(end(Keypair.generate().publicKey)).rejects.toThrow(/no locked stake/); expect(await s.sendPlan(end())).toBe("ok"); expect((await row()).lock).toEqual(FREE); expect((await row()).unopened).toEqual(priced);
      const [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me }; expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); invalidateReads(); expect(await s.sendPlan(planLockedTake(s.c, at))).toBe("ok"); expect(s.usdc()).toBe(HAS - DEAD);
    }
  }, 60_000);
  it("a market that was never opened with somebody in it waits the day, like any other", async () => {
    const s = await creatorOf(); s.stopBefore(PRICE); await s.press(); const market = new PublicKey((await s.left())[0]!.launch.market), core = s.w.programs.percolator, was = Buffer.from(s.w.data(market)), legs = (b: Buffer) => { try { return parseMarket(b).activeLegs; } catch { return -1n; } };
    const at = Array.from({ length: was.length - 7 }, (_, i) => i).find((i) => { const b = Buffer.from(was); b.writeBigUInt64LE(7n, i); return legs(b) === 7n; })!, b = Buffer.from(was); b.writeBigUInt64LE(1n, at); s.w.setData(market, core, b);
    s.w.warp((s.w.market(market).maxStaleness as bigint) + 10n); invalidateReads(); const row = (await s.stakes(market))[0]!; expect(row.lock!.ends).toBeUndefined(); expect(row.unopened).toEqual({}); await expect(planStakeEnd(s.c, { market, wallet: s.me })).rejects.toThrow(/can still get a price/);
  }, 60_000);
  it("an open market that nobody is in, from a node that gives nothing at its settings' address: its vault's account says it is open, and it waits the day", async () => {
    const s = await creatorOf(), market = (await s.press()).market!, c = mute(s, market), row = async () => (await s.stakes(market, c)).find((b) => b.lock)!, end = () => planStakeEnd(c, { market, wallet: s.me });
    s.w.warp((s.w.market(market).maxStaleness as bigint) + 10n); invalidateReads(); expect((await row()).lock).toEqual(HELD); expect((await row()).unopened).toBeUndefined(); await expect(end()).rejects.toThrow(/can still get a price/);
    s.w.warp(endSlots()); invalidateReads(); expect((await row()).lock).toEqual({ ...HELD, ends: "end" }); expect((await row()).unopened).toBeUndefined(); await expect(end()).resolves.toBeTruthy();
  }, 60_000);
  it("the shorter wait takes two answers: where the list of the controller's accounts is not answered, the market is still listed as never opened and waits the day", async () => {
    const s = await creatorOf(); s.stopBefore(PRICE); await s.press(); const market = new PublicKey((await s.left())[0]!.launch.market), c = mute(s, market, true), row = async () => (await s.stakes(market, c)).find((b) => b.lock)!, end = () => planStakeEnd(c, { market, wallet: s.me });
    s.w.warp((s.w.market(market).maxStaleness as bigint) + 10n); invalidateReads(); expect((await row()).unopened).toEqual({ unchecked: true }); expect((await row()).lock!.ends).toBeUndefined(); await expect(end()).rejects.toThrow(/could not be checked just now, so it was not ended and nothing was sent/); expect(await stakeEndStillPriced(c, { market, wallet: s.me })).toBe("unread"); expect(await stakeEndStillPriced(s.c, { market, wallet: s.me })).toBe(false);
    s.w.warp(endSlots()); invalidateReads(); expect((await row()).lock!.ends).toBe("end"); await expect(end()).resolves.toBeTruthy();
  }, 60_000);
  it("a read that only lists, through a node that has the record and not yet its market, keeps the note: the launch is listed again by the next read", async () => {
    const s = await creatorOf(); s.stopBefore(PRICE); await s.press(); const u = (await s.left())[0]!, market = new PublicKey(u.launch.market), conn = s.c.conn;
    const behind: Any = { ...s.c, conn: Object.assign(Object.create(conn), { getMultipleAccountsInfo: async (ks: PublicKey[], o?: unknown) => (await conn.getMultipleAccountsInfo(ks, o)).map((a: Any, i: number) => (ks[i]!.equals(market) ? null : a)) }) };
    const list = async (ctx: Any) => { invalidateReads(); return (await unfinishedHere({ ctx, store: s.store, creator: s.me }, true)).map((x) => x.launch.market); };
    for (let i = 0; i < 3; i++) { invalidateReads(); expect(await unfinishedHere({ ctx: behind, store: s.store, creator: s.me })).toEqual([]); } // the launch page's own read, and its press
    expect((await s.press({ resume: u.launch.record, ctx: behind })).said).not.toBe("ready"); expect(await list(behind)).toEqual([]); expect(await list(s.c)).toEqual([u.launch.market]); expect((await s.press({ resume: u.launch.record })).said).toBe("ready");
  }, 60_000);
  it("the launch page keeps the note of an ended market while the creator's stake is still in it, and drops it once the stake is out", async () => {
    const s = await creatorOf(); s.stopBefore(PRICE); await s.press(); const u = (await s.left())[0]!, market = new PublicKey(u.launch.market), notes = () => pendingLaunches(s.store, s.c.dep.launcher.cfg, s.me).map((p) => p.market);
    s.end(market); s.settle(market); expect(await s.left()).toEqual([]); expect(notes()).toEqual([u.launch.market]);
    const [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me }; expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); invalidateReads(); expect(await s.sendPlan(planLockedTake(s.c, at))).toBe("ok");
    expect(await s.left()).toEqual([]); expect(notes()).toEqual([]);
  }, 60_000);
  it("the opening writes nothing on the market's own account, and only the controller can put an account under the address that the vault's account is under", async () => {
    const s = await creatorOf(); s.stopBefore(OPEN); await s.press(); const u = (await s.left())[0]!, market = new PublicKey(u.launch.market), before = Buffer.from(s.w.data(market));
    const owner = RC.deriveRcPda(s.c.dep.risk.program, RC.deriveRiskCfg(s.c.dep.risk.program, market, s.me)[0])[0], at = Keypair.generate(), core = s.w.programs.percolator;
    const theirs = initPortfolio(core, { dex: s.c.lean.deployment.dex, portfolio: at.publicKey, owner }); for (const k of theirs.keys) if (k.pubkey.equals(owner)) k.isSigner = false;
    expect(s.put([SystemProgram.createAccount({ fromPubkey: s.me, newAccountPubkey: at.publicKey, lamports: 10_000_000, space: PORTFOLIO_SIZE, programId: core }), theirs], [s.creator, at])).toMatch(/^refused/);
    expect((await s.press({ resume: u.launch.record })).said).toBe("ready"); expect(Buffer.from(s.w.data(market)).equals(before)).toBe(true);
  }, 60_000);
  it("a market that is open and that nobody trades in: after a day without a price its creator ends and settles it in one step, not before, and nobody without a lock does", async () => {
    {
      const s = await creatorOf(); const r = await s.press(), market = r.market!, of = async () => (await s.stakes(market)).find((b) => b.lock)!.lock, end = (wallet = s.me) => planStakeEnd(s.c, { market, wallet }), HELD_ = HELD;
      expect(await of()).toEqual(HELD_); expect((await s.stakes(market)).find((b) => b.lock)!.unopened).toBeUndefined(); await expect(end()).rejects.toThrow(/can still get a price/); s.w.warp((s.w.market(market).maxStaleness as bigint) + 10n); expect(await of()).toEqual(HELD_); await expect(end()).rejects.toThrow(/can still get a price/); // Core would allow it now
      s.w.warp(endSlots()); expect(await of()).toEqual({ ...HELD_, ends: "end" }); await expect(end(Keypair.generate().publicKey)).rejects.toThrow(/no locked stake/); const plan = await end(); expect(plan.ends!.market.equals(market)).toBe(true); expect(await s.sendPlan(end())).toBe("ok"); expect(await of()).toEqual(FREE);
      await expect(end()).rejects.toThrow(/has ended/); const [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me }; expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok");
    }
    const s = await creatorOf(), market = (await s.press()).market!; s.end(market); expect((await s.stakes(market))[0]!.lock).toEqual({ ...HELD, ends: "settle" }); expect(await s.sendPlan(planStakeEnd(s.c, { market, wallet: s.me }))).toBe("ok"); expect((await s.stakes(market))[0]!.lock).toEqual(FREE);
  }, 60_000);
  it("with somebody in it: not while a price can still come, and once none can it winds down and is settled only when everyone is out", async () => {
    const s = await creatorOf(), market = (await s.press()).market!, core = s.w.programs.percolator, was = Buffer.from(s.w.data(market)), legs = (b: Buffer) => { try { return parseMarket(b).activeLegs; } catch { return -1n; } };
    const at = Array.from({ length: was.length - 7 }, (_, i) => i).find((i) => { const b = Buffer.from(was); b.writeBigUInt64LE(7n, i); return legs(b) === 7n; })!, someone = (n: bigint) => { const b = Buffer.from(s.w.data(market)); b.writeBigUInt64LE(n, at); s.w.setData(market, core, b); invalidateReads(); }, end = () => planStakeEnd(s.c, { market, wallet: s.me });
    someone(1n); s.w.warp((s.w.market(market).maxStaleness as bigint) + endSlots() + 10n); s.w.post(s.x, 100n * U + 37n); invalidateReads(); expect((await s.stakes(market))[0]!.lock).toEqual({ ...HELD, ends: "end" }); await expect(end()).rejects.toThrow(/can still get a price/);
    someone(1n); s.w.warp((s.w.market(market).maxStaleness as bigint) + endSlots() + 10n); invalidateReads(); const plan = await end(); expect(plan.instructions).toHaveLength(1); expect(await s.sendPlan(end())).toBe("ok"); expect((await s.stakes(market))[0]!.lock).toEqual(HELD); await expect(end()).rejects.toThrow(/everyone in it is settled/);
    someone(0n); expect((await s.stakes(market))[0]!.lock).toEqual({ ...HELD, ends: "settle" });
  }, 60_000);
  it("a wallet that signs all at once: one approval for a launch, and one for a launch that goes on", async () => {
    for (const stopped of [false, true]) {
    const s = await creatorOf(), asked: number[] = []; let stop = stopped ? 1 : -1, n = 0;
    net.broadcast = (tx) => { if (stop >= 0 && n >= stop) throw new Error("closed"); n++; const r = s.w.svm.sendTransaction(getTransactionDecoder().decode((tx as Transaction).serialize())); invalidateReads(); if ("err" in r) throw new Error(`Transaction failed: ${r.toString()}`); /* all of them carry one block hash, so it must not end between them */ return `sig${n}`; };
    const deps = { sender: undefined, wallet: { publicKey: s.me, signTransaction: async (t: Transaction) => t, signAllTransactions: async (ts: Transaction[]) => { asked.push(ts.length); for (const t of ts) { t.partialSign(s.creator); } return ts; } } };
    const first = await s.press({ deps }); expect(asked).toEqual([4]); if (!stopped) { expect(first.said).toBe("ready"); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER); continue; }
    const [u] = await s.left(); expect(u!.state.stage).toBe("made"); expect(s.usdc()).toBe(HAS); stop = -1;
    const r = await s.press({ deps, resume: u!.launch.record }); expect(r.said).toBe("ready"); expect(asked).toEqual([4, 3]); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
    }
  }, 60_000);
  it("the known program is recognised, and another one, or none, is not used: the launch is as before", async () => {
    const s = await creatorOf(); expect(readFileSync(ELF!).length).toBe(STAKE_LOCK_BUILD.bytes); expect(await stakeLockThere(s.c)).toBe(true); expect(await stakeLockThere(s.plain)).toBe(false);
    const other = Buffer.from(readFileSync(ELF!)); other[20_000] ^= 1; s.node.lock = programData(other); expect(await stakeLockThere(s.c)).toBe(false);
    // asked before anything is sent; the yes then makes a plain deposit
    const asked = await s.press(); expect(asked.said).toBe(askNoLock(false)); expect(s.sent).toEqual([]); expect(s.usdc()).toBe(HAS);
    const r = await s.press({ plainOk: asked.ask.answer }); expect(r).toMatchObject({ said: "ready", plain: true }); expect(s.sent).toEqual([ACCOUNTS, MARKET, PRICE, OPEN]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([undefined]);
  }, 60_000);
  it("a wallet that adds to the transaction until it is too long: the stake follows the market by itself, into the lock, for one approval more, and is paid once", async () => {
    const s = await creatorOf(), asked: string[][] = []; let n = 0; s.w.svm.addProgramFromFile(LIGHTHOUSE_PROGRAM_ID, join(process.env.LEAN_ELF_DIR!, "noop.so"));
    const guard = { programId: new PublicKey(LIGHTHOUSE_PROGRAM_ID), keys: [], data: Buffer.alloc(0) }; // 35 bytes: the market's transaction has room for 22, the last one, which the lock does not change, for 35
    net.broadcast = (tx) => { const r = s.w.svm.sendTransaction(getTransactionDecoder().decode((tx as Transaction).serialize())); invalidateReads(); if ("err" in r) throw new Error(`Transaction failed: ${r.toString()}`); return `sig${++n}`; };
    const deps = { sender: undefined, wallet: { publicKey: s.me, signTransaction: async (t: Transaction) => t, signAllTransactions: async (ts: Transaction[]) => { asked.push(ts.map((t) => `${t.instructions.length}`)); for (const t of ts) { t.add(guard); t.partialSign(s.creator); } return ts; } } };
    const r = await s.press({ deps }); expect(r).toMatchObject({ said: "ready", plain: false }); // counted as it comes back, before anything is sent: the second approval holds the accounts again, and the stake by itself
    expect(asked.map((x) => x.length)).toEqual([4, 5]); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]); expect(s.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
  }, 60_000);
  /** a launch whose market is in and whose stake, sent after it, is on its way: `late` can still land */
  const onItsWay = async () => {
    const s = await creatorOf(), held: { plan: Any } = { plan: null }; let long = true;
    s.hooks.before = (l, plan) => { if (l === MARKET && long) { long = false; throw new Error("Transaction too large: 1250 > 1232"); } if (l === STAKE) { held.plan = plan; s.hooks.before = undefined; throw new Error("confirmation timeout: it may still land"); } };
    expect((await s.press()).said).toMatch(/may still arrive/); const [u] = await s.left(); expect(u!.state).toMatchObject({ stage: "market", buffered: false, lockReady: true }); expect(s.usdc()).toBe(HAS);
    return { s, record: u!.launch.record, receipt: launchKeys(Keypair.fromSeed(Uint8Array.from(u!.launch.relay))).receipt.publicKey, lands: () => s.put(held.plan.instructions, [s.creator, ...held.plan.signers]), noLock: () => { const other = Buffer.from(readFileSync(ELF!)); other[20_000] ^= 1; s.node.lock = programData(other); } };
  }, paid = HAS - LP - DEFAULT_BUFFER;
  it("a stake that was to follow the market and did not land goes into the lock by itself, before the price, and the first one cannot land any more", async () => {
    const { s, record, receipt, lands } = await onItsWay(), r = await s.press({ resume: record }); expect(r).toMatchObject({ said: "ready", plain: false }); expect(s.sent).toEqual([ACCOUNTS, MARKET, STAKE, PRICE, OPEN]); expect(s.usdc()).toBe(paid);
    const [stake] = await s.stakes(r.market!); expect(stake!.lock).toEqual(HELD); expect(stake!.address.equals(receipt)).toBe(true); expect(lands()).toMatch(/^refused/); expect(s.usdc()).toBe(paid);
  }, 60_000);
  it("... also when the wallet gave another permission since: it is given again in the same transaction", async () => {
    const { s, record } = await onItsWay(); expect(s.put([createApproveInstruction(s.ata, Keypair.generate().publicKey, s.me, 5n)], [s.creator])).toBe("ok");
    const r = await s.press({ resume: record }); expect(r).toMatchObject({ said: "ready", plain: false }); expect(s.sent).toEqual([ACCOUNTS, MARKET, STAKE, PRICE, OPEN]); expect(s.sizes[STAKE]).toBeLessThanOrEqual(MAX_TX_BYTES); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]); expect(s.usdc()).toBe(paid);
  }, 60_000);
  it("... and without the lock it goes in with the price, into the receipt that was made for it, and the creator is told: the two cannot both land", async () => {
    const { s, record, receipt, lands, noLock } = await onItsWay(); noLock(); const asked = await s.press({ resume: record }); expect(asked.said).toBe(askNoLock(true, true)); expect(s.sent).toEqual([ACCOUNTS, MARKET]); expect(s.usdc()).toBe(HAS);
    const r = await s.press({ resume: record, plainOk: asked.ask.answer }); expect(r).toMatchObject({ said: "ready", plain: true }); expect(s.sent).toEqual([ACCOUNTS, MARKET, BOTH, OPEN]); expect(s.usdc()).toBe(paid);
    const [stake] = await s.stakes(r.market!); expect(stake!.lock).toBeUndefined(); expect(stake!.address.equals(receipt)).toBe(true); expect(lands()).toMatch(/^refused/); expect(s.usdc()).toBe(paid);
  }, 60_000);
  it("... and when it lands after all, before that press or in the middle of it, it is found there and no second one is paid", async () => {
    for (const lock of [true, false]) for (const when of ["before", "in it"]) {
      const { s, record, lands, noLock } = await onItsWay(), says: string[] = []; if (!lock) noLock(); if (when === "before") says.push(lands());
      // the page asks for the price feed after it has looked at the launch, and before it pays
      const again = { resume: record, ...(when === "in it" ? { deps: { feed: async () => { if (!says.length) says.push(lands()); return s.feed; } } } : {}) };
      let r = await s.press(again);
      // without the lock, and the stake not there yet: asked before the server is, and the yes goes on to where it lands
      if (r.ask) { expect([lock, when, says]).toEqual([false, "in it", []]); r = await s.press({ ...again, plainOk: r.ask.answer }); }
      expect(says).toEqual(["ok"]); expect(r).toMatchObject({ said: "ready", plain: false }); expect(s.sent).toEqual([ACCOUNTS, MARKET, PRICE, OPEN]); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]); expect(s.usdc()).toBe(paid);
    }
  }, 120_000);
  it("another permission given in the middle of a launch: the lock is made ready once more, and the stake is in it", async () => {
    const s = await creatorOf(); s.hooks.before = (l) => { if (l !== MARKET) return; s.hooks.before = undefined; expect(s.put([createApproveInstruction(s.ata, Keypair.generate().publicKey, s.me, 5n)], [s.creator])).toBe("ok"); };
    const r = await s.press(); expect(r).toMatchObject({ said: "ready", plain: false }); expect(s.sent).toEqual([ACCOUNTS, AGAIN, MARKET, PRICE, OPEN]); expect((await s.stakes(r.market!)).map((b) => b.lock)).toEqual([HELD]); expect(s.usdc()).toBe(paid);
  }, 60_000);
  /** the fund of `market` holds `pct` percent of what it holds now, the money in the dex's vault with it */
  const fund = (s: S, market: PublicKey, pct: bigint) => {
    const d = s.w.data(market) as Buffer, v = s.w.data(s.w.vault) as Buffer, was = d.readBigUInt64LE(MktOff.buffer), to = (was * pct) / 100n;
    v.writeBigUInt64LE(v.readBigUInt64LE(64) + to - was, 64); d.writeBigUInt64LE(to, MktOff.buffer); s.w.setData(market, s.w.programs.percolator, d); s.w.setData(s.w.vault, TOKEN_PROGRAM_ID, v); invalidateReads();
  };
  it.each([["up by half", 150n], ["up by 2 percent", 102n], ["down by 40 percent", 60n]] as const)("resolved and asked, then the fund goes %s: the take pays what the button shows", async (_, pct) => {
    const s = await creatorOf(), market = (await s.press()).market!, [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me };
    s.end(market); s.settle(market); const asked = (await s.stakes(market))[0]!.worth; expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); fund(s, market, pct);
    s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); invalidateReads();
    const st = bufferState((await s.stakes(market)).find((b) => b.lock)!), pays = st.at === "ready" ? st.pays : 0n, had = s.usdc();
    expect(st.at).toBe("ready"); expect(pays > asked).toBe(pct > 100n); expect(pays < asked).toBe(pct < 100n);
    expect(await s.sendPlan(planLockedTake(s.c, { ...at, shown: pays }))).toBe("ok"); expect(s.usdc() - had).toBe(pays);
  }, 60_000);
  it.each([["still runs", false], ["is settled", true]] as const)("asked after the creator's notice while the market runs, then the fund grows: the take pays what the button shows while the market %s", async (_, settled) => {
    const s = await creatorOf(), market = (await s.press()).market!, risk = s.w.addons.riskController as PublicKey, cfg = (await readMarketItems(s.c, s.me)).find((m) => m.address.equals(market))!.riskCfg!, [stake] = await s.stakes(market), at = { receipt: stake!.address, owner: s.me };
    expect(s.put([noticeIx(risk, { cfg, creator: s.me })], [s.creator])).toBe("ok"); const end = (await s.stakes(market))[0]!.lock!.end!;
    // the world's clock follows its slots, so the notice's date is set again after each step
    const over = () => { const c = s.w.svm.getClock(); c.unixTimestamp = end; s.w.svm.setClock(c); invalidateReads(); }; over();
    const asked = (await s.stakes(market))[0]!.worth; expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok"); fund(s, market, 150n);
    s.w.warp(stake!.pool.withdrawDelaySlots + stake!.pool.cooldownSlots + 1n); over();
    if (settled) { s.end(market); s.settle(market); over(); }
    const st = bufferState((await s.stakes(market)).find((b) => b.lock)!), pays = st.at === "ready" ? st.pays : 0n, had = s.usdc();
    // while it runs the request's own limit holds and the page says what stays; settled, the shares' part is paid
    expect(st.at).toBe("ready"); expect(pays > asked).toBe(settled); expect(st.at === "ready" && (st.gainLeft ?? 0n) > 0n).toBe(!settled);
    expect(await s.sendPlan(planLockedTake(s.c, { ...at, shown: pays }))).toBe("ok"); expect(s.usdc() - had).toBe(pays);
  }, 60_000);
  it("the creator's notice: the page has its date, everybody reads the same, and from it on the stake can leave while the market still runs", async () => {
    const s = await creatorOf(), market = (await s.press()).market!, risk = s.w.addons.riskController as PublicKey, items = await readMarketItems(s.c, s.me), cfg = items.find((m) => m.address.equals(market))!.riskCfg!, of = async () => (await s.stakes(market))[0]!.lock!, at = { receipt: (await s.stakes(market))[0]!.address, owner: s.me };
    expect(await publicHeld(s.c, market)).toMatchObject({ at: "locked", end: null }); expect((await publicHeld(s.c, market))!.amount).toBeGreaterThanOrEqual(DEFAULT_BUFFER - DEAD); expect(await publicHeld(s.plain, market)).toBeNull();
    expect(s.put([noticeIx(risk, { cfg, creator: s.me })], [s.creator])).toBe("ok"); const { end } = await of(); expect(end).not.toBeNull(); expect(await publicHeld(s.c, market)).toMatchObject({ at: "locked", end }); expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("refused 1400");
    const clock = s.w.svm.getClock(); expect(end! - BigInt(clock.unixTimestamp)).toBeLessThanOrEqual(NOTICE_SECS); clock.unixTimestamp = end!; s.w.svm.setClock(clock); invalidateReads(); expect(await of()).toMatchObject({ at: "free", end }); expect(await publicHeld(s.c, market)).toBeNull(); expect(await s.sendPlan(planLockedAsk(s.c, at))).toBe("ok");
    // what is added beside it is free also after the lock has paid out: the program held what the market was started with
    const [own] = await s.stakes(market); s.w.warp(own!.pool.withdrawDelaySlots + own!.pool.cooldownSlots + 1n); const then = s.w.svm.getClock(); then.unixTimestamp = end!; s.w.svm.setClock(then); invalidateReads(); expect(await s.sendPlan(planLockedTake(s.c, at))).toBe("ok"); expect(await s.sendPlan(planBufferAdd(s.c, { market, owner: s.me, amount: 5n * TU }))).toBe("ok");
    const rows = await s.stakes(market); expect(rows.map((b) => [b.lock, b.beside])).toEqual([[undefined, DEFAULT_BUFFER]]); expect(heldInLock(rows)).toBe(true);
  }, 60_000);
});
