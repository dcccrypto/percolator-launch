// @vitest-environment node
/**
 * fb-1 (final review B, 26 Dec): a stranger who watches the chain made each new market's loss buffer first and spoiled it for 2 USDC, between the market step and the price step: 5 of 5 launches
 * stopped. Now the pool is made, and first paid into, by the transaction that makes the market. Here he tries whatever he can after EVERY transaction of a launch, on the real programs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, companions, createMarket, depositBuffer, insDeposit, insInitPool, parseInsPool, startWindDown } from "@percolator/lean";
import { ELSEWHERE, launchTokenFlow, pendingLaunches, readTokenLaunch, unfinishedHere } from "@/lib/engine/addons/token-launch";
import { BUFFER_SPOILT, ELSEWHERE_BUFFERED, ENDED_BUFFERED, UNKNOWN_MARKET } from "@/lib/engine/addons/token-launch/flow";
import { keepPending, keysOf, launchKeys, relaySeedOf } from "@/lib/engine/addons/token-launch/state";
import { planRehearsal, tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld } from "../engine/addons/real-world";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;
const { launcher: L, riskController: RC } = companions, STEPS = ["make the market's accounts", "create the market and its insurance fund", "set its price", "open the market"], HAS = 5_000n * U, LP = 1_000n * TU;
const people = async () => {
  const s = await realWorld(), { w, x, conn, ctx } = s, creator = Keypair.generate(), bad = Keypair.generate(), mint = ctx.lean.deployment.quoteMint; w.fund(creator.publicKey); w.fund(bad.publicKey);
  const ata = getAssociatedTokenAddressSync(mint, creator.publicKey); w.send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata, creator.publicKey, mint), createTransferInstruction(w.tokenAccount(creator.publicKey, HAS), ata, creator.publicKey, HAS)], [creator]).must();
  const badUsdc = w.tokenAccount(bad.publicKey, 1_000n * U), sent: string[] = [], sizes: number[] = [], asked: number[] = [], signed = new Map<string, string>();
  const full = Object.assign(Object.create(conn), { getBalance: async () => 5_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: `${w.tokens(ata)}` } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }] });
  const c = { ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as Any, env = await tokenLaunchEnv(c);
  /** a transaction as it is, signed by `by`; the program's number when it is refused */
  const put = (ixs: TransactionInstruction[], by: Keypair[]): string => { w.svm.expireBlockhash?.(); const t = new Transaction({ feePayer: by[0]!.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...ixs); t.sign(...by); sizes.push(t.serialize().length); const r = w.sendSigned(t); return r.ok ? "ok" : `refused ${r.code ?? /InstructionError\(\d+, (\w+)/.exec(r.logs)?.[1]}`; };
  const feed = { status: "ready" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, priceUsd: null, flags: [] };
  const store = memoryLaunchStore(), hooks: { before?: (label: string) => void | Promise<void>; after?: (label: string) => void | Promise<void> } = {};
  const sender = async ({ plan }: Any) => { asked.push(1); await hooks.before?.(plan.label); const r = put(plan.instructions, [creator, ...plan.signers]); if (r !== "ok") throw new Error(`Transaction failed: {"InstructionError":[0,{"Custom":${r.split(" ")[1]}}]}`); sent.push(plan.label); invalidateReads(); await hooks.after?.(plan.label); return `sig${sent.length}`; };
  const deps = (o: object = {}) => ({ ctx: c, wallet: { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t }, store, feed: async () => feed, sender, sleep: async () => {}, ...o }) as Any;
  const args = (resume?: string) => ({ mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: LP, bufAmount: DEFAULT_BUFFER }, ...(resume ? { resume: new PublicKey(resume) } : {}) });
  const press = (o: { resume?: string; deps?: object } = {}) => { invalidateReads(); return launchTokenFlow(deps(o.deps), args(o.resume)).then((r) => ({ stage: r.state.stage as string, market: new PublicKey(r.market), record: r.record }), (e: Error) => ({ stage: e.message, market: null, record: null })); };
  const pool = (market: PublicKey) => L.deriveBufferPool(env.insuranceModule, market, env.cfg.bufCooldown, env.cfg.bufDelay)[0], shares = (market: PublicKey) => parseInsPool(w.data(pool(market))).totalShares;
  const notes = () => pendingLaunches(store, c.dep.launcher.cfg, creator.publicKey), left = () => { invalidateReads(); return unfinishedHere({ ctx: c, store, creator: creator.publicKey }); };
  return { ...s, c, env, creator, bad, ata, badUsdc, put, sent, sizes, asked, signed, store, hooks, press, pool, shares, notes, left, usdc: () => w.tokens(ata) as bigint };
};
type P = Awaited<ReturnType<typeof people>>;
/** the accounts of a launch as a stranger sees them: addresses without their keys */
const unsigned = (ix: TransactionInstruction, ...keys: PublicKey[]) => new TransactionInstruction({ programId: ix.programId, data: ix.data, keys: ix.keys.map((k) => (keys.some((x) => x.equals(k.pubkey)) ? { ...k, isSigner: false } : k)) });
/** everything he can do with 2 USDC to the newest launch; what each attempt came to */
async function strike(p: P): Promise<Record<string, string>> {
  const n = p.notes()[0]!, record = new PublicKey(n.record), market = new PublicKey(n.market), { env, bad, w } = p, on = { dex: env.dex, mint: env.quoteMint, vault: env.vault, market }, pool = p.pool(market), out: Record<string, string> = {}, relay = Keypair.fromSeed(Uint8Array.from(n.relay)).publicKey, theirs = launchKeys(Keypair.fromSeed(Uint8Array.from(n.relay))).receipt.publicKey;
  const rent = await p.conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), deposit = (receipt: PublicKey, amount = 1_001n) => insDeposit(env.insuranceModule, { ...on, pool, receipt, owner: bad.publicKey, percolatorProgram: env.percolator, sourceToken: p.badUsdc, amount, minShares: 0n, freshReceipt: true });
  const init = insInitPool(env.insuranceModule, { payer: bad.publicKey, market, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 });
  // lamports where an account will be
  for (const [name, at] of [["pool", pool], ["relay", relay], ["risk", RC.deriveRiskCfg(w.addons.riskController, market, p.creator.publicKey)[0]]] as const) out[`lamports ${name}`] = p.put([SystemProgram.transfer({ fromPubkey: bad.publicKey, toPubkey: at, lamports: 1_000_000 })], [bad]);
  out.pool = p.put([init], [bad]);
  // the empty receipt and the empty market for himself, without their keys
  out.receipt = p.put([unsigned(deposit(theirs), theirs)], [bad]);
  const mine = Keypair.generate(), launch = (await planRehearsal(p.c, env, { creator: bad.publicKey, keys: { record: { publicKey: record } as Keypair, market: { publicKey: market } as Keypair, receipt: mine }, relay: mine.publicKey, maxOi: 1_000_000n })).instructions[2]!;
  out.market = p.put([unsigned(launch, record, market)], [bad]);
  // the same two straight at the programs that own them: the receipt for the pool of ANOTHER market, which is there and takes deposits, and a market of his own by Core itself
  const other = p.x.market, theirPool = L.deriveBufferPool(env.insuranceModule, other, env.cfg.bufCooldown, env.cfg.bufDelay)[0]; expect(w.exists(theirPool)).toBe(true);
  const elsewhere = (receipt: PublicKey) => insDeposit(env.insuranceModule, { ...on, market: other, pool: theirPool, receipt, owner: bad.publicKey, percolatorProgram: env.percolator, sourceToken: p.badUsdc, amount: 1_000_000n, minShares: 0n, freshReceipt: true });
  out.receiptElsewhere = p.put([unsigned(elsewhere(theirs), theirs)], [bad]);
  const his = (at: PublicKey) => createMarket(env.percolator, { dex: env.dex, market: at, mint: env.quoteMint, oracleAuth: bad.publicKey, terms: { ...w.terms(), rentTo: bad.publicKey } });
  out.marketByCore = p.put([unsigned(his(market), market)], [bad]);
  // (both are refused for the missing signature and nothing else: with accounts of his own they go through)
  const r2 = Keypair.generate(), m2 = Keypair.generate(), fresh = async (k: Keypair, space: number, programId: PublicKey) => SystemProgram.createAccount({ fromPubkey: bad.publicKey, newAccountPubkey: k.publicKey, lamports: await p.conn.getMinimumBalanceForRentExemption(space), space, programId });
  out.control = `${p.put([await fresh(r2, MODULE_INS_RECEIPT_SIZE, env.insuranceModule), elsewhere(r2.publicKey)], [bad, r2])}, ${p.put([await fresh(m2, MARKET_SIZE, env.percolator), his(m2.publicKey)], [bad, m2])}`;
  // a little into the pool and a present that makes every later share dear
  const receipt = Keypair.generate();
  out.spoil = p.put([SystemProgram.createAccount({ fromPubkey: bad.publicKey, newAccountPubkey: receipt.publicKey, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: env.insuranceModule }), deposit(receipt.publicKey), depositBuffer(env.percolator, { ...on, depositor: bad.publicKey, sourceToken: p.badUsdc, amount: 2n * TU })], [bad, receipt]);
  return out;
}
afterEach(() => { invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("a stranger between the steps of a launch", () => {
  it("control: nobody there. Four transactions, all under the packet limit; the creator is the first in the pool, with enough shares to earn fees", async () => {
    const p = await people(), r = await p.press(); expect(r.stage).toBe("ready"); expect(p.sent).toEqual(STEPS); expect(Math.max(...p.sizes)).toBeLessThan(1_232 - 60);
    expect(p.shares(r.market!)).toBe(DEFAULT_BUFFER); expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER); expect(p.notes()).toEqual([]);
  }, 60_000);
  it("he strikes after every transaction, five launches in a row: all five open, and nothing he does before the creator's money is in is taken", async () => {
    const p = await people(), log: Record<string, Record<string, string>[]> = {}; p.hooks.after = async (label) => { if (label !== "open the market") (log[label] ??= []).push(await strike(p)); };
    for (let i = 0; i < 5; i++) {
      const before = p.usdc(), r = await p.press(); expect(r.stage).toBe("ready"); expect(before - p.usdc()).toBe(LP + DEFAULT_BUFFER);
      expect(p.shares(r.market!)).toBeGreaterThanOrEqual(1_000_000n); const st = (await readBuffers(p.c, p.creator.publicKey)).find((b) => b.pool.market.equals(r.market!))!; expect(st.worth).toBeGreaterThanOrEqual(DEFAULT_BUFFER - 1_000n); // the dead shares are 0.001 USDC
      if (i < 4) p.put([createTransferInstruction(p.w.tokenAccount(p.creator.publicKey, 1_200n * U), p.ata, p.creator.publicKey, 1_200n * U)], [p.creator]);
    }
    console.log(JSON.stringify(Object.fromEntries(Object.entries(log).map(([k, v]) => [k, v[0]])), null, 1));
    expect(STEPS.slice(0, 3).map((s) => log[s]!.length)).toEqual([5, 5, 5]);
    for (const x of log[STEPS[0]!]!) { for (const k of ["pool", "receipt", "market", "spoil"]) expect(x[k]).toMatch(/^refused/); for (const k of ["market", "receiptElsewhere", "marketByCore"]) expect(x[k]).toBe("refused MissingRequiredSignature"); expect(x.control).toBe("ok, ok"); }
    for (const s of STEPS.slice(1, 3)) for (const x of log[s]!) { expect(x.pool).toMatch(/^refused/); expect(x.market).toMatch(/^refused/); expect(x.receipt).toMatch(/^refused/); expect(x.spoil).toBe("ok"); /* after the creator: his 2 USDC are a present to the buffer */ }
  }, 120_000);
});

describe.skipIf(!SDK)("a launch that stops on the way, in the new order: the money goes in once, or not at all", () => {
  const stopAfter = (p: P, label: string, why = "closed") => { p.hooks.after = (l) => { if (l === label) { p.hooks.after = undefined; throw new Error(why); } }; };
  it("its accounts are there and empty: this browser goes on with them, another one says so; none of the USDC is in", async () => {
    const p = await people(); p.hooks.before = (l) => { if (l === STEPS[1]) { p.hooks.before = undefined; throw new Error("User rejected the request."); } };
    expect((await p.press()).stage).toMatch(/reject/i); const [u] = await p.left(); expect(u).toMatchObject({ unsure: false, state: { stage: "made" } }); expect(p.usdc()).toBe(HAS); const n = p.asked.length;
    expect((await p.press({ resume: u!.launch.record, deps: { store: memoryLaunchStore() } })).stage).toBe(ELSEWHERE); expect(p.asked).toHaveLength(n);
    await strike(p); const r = await p.press({ resume: u!.launch.record }); expect(r.stage).toBe("ready"); expect(r.record).toBe(u!.launch.record); expect(p.sent).toEqual(STEPS); expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER); expect(p.notes()).toEqual([]);
  }, 60_000);
  it("the answer to any of its transactions is lost: the same launch goes on, nothing is paid twice", async () => {
    for (const label of STEPS.slice(0, 3)) {
      const p = await people(); stopAfter(p, label, "Confirmation timeout (90s) — tx may still land. Check explorer: x"); let r = await p.press();
      if (r.stage !== "ready") { const [u] = await p.left(); r = await p.press({ resume: u!.launch.record }); } expect(r.stage).toBe("ready"); expect(p.sent).toEqual(STEPS); expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
    }
  }, 90_000);
  it("not known whether the market's transaction went out: it says so, and Finish launch sends it again; when the first one lands as well, only one of them does", async () => {
    const p = await people(); let held: (() => string) | null = null, sender = 0; const real = p.put;
    const deps = { sender: async ({ plan }: Any) => { if (plan.label === STEPS[1] && !sender++) { const ixs = plan.instructions, by = [p.creator, ...plan.signers]; held = () => real(ixs, by); throw new Error("Confirmation timeout (90s) — tx may still land. Check explorer: x"); } const r = real(plan.instructions, [p.creator, ...plan.signers]); if (r !== "ok") throw new Error(`Transaction failed: {"InstructionError":[0,{"Custom":${r.split(" ")[1]}}]}`); invalidateReads(); return "sig"; } };
    expect((await p.press({ deps })).stage).toBe(UNKNOWN_MARKET); const [u] = await p.left(); expect(u!.state.stage).toBe("made");
    expect((await p.press({ resume: u!.launch.record, deps })).stage).toBe("ready"); expect(held!()).toMatch(/^refused/); expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
  }, 60_000);
  it("stopped with the market and the buffer there: the buffer is not paid again; another browser is told where the money is; two tabs finish it once", async () => {
    const p = await people(); p.hooks.before = (l) => { if (l === STEPS[2]) { p.hooks.before = undefined; throw new Error("User rejected the request."); } }; await p.press(); const [u] = await p.left();
    expect(u!.state).toMatchObject({ stage: "market", buffered: true }); expect(p.usdc()).toBe(HAS - DEFAULT_BUFFER); expect((await p.press({ resume: u!.launch.record, deps: { store: memoryLaunchStore() } })).stage).toBe(ELSEWHERE_BUFFERED);
    expect(await readTokenLaunch(p.c, p.creator.publicKey, new PublicKey(u!.launch.record))).toMatchObject({ buffered: true }); // without the note: found by the wallet
    await strike(p); const both = await Promise.all([p.press({ resume: u!.launch.record }), p.press({ resume: u!.launch.record })]); if (!both.some((x) => x.stage === "ready")) expect((await p.press({ resume: u!.launch.record })).stage).toBe("ready");
    expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
  }, 60_000);
  it("the market ended before it got its price: the page says that the buffer is in it, and it is on the portfolio's list", async () => {
    const p = await people(); p.hooks.before = (l) => { if (l === STEPS[2]) { p.hooks.before = undefined; throw new Error("closed"); } }; await p.press(); const [u] = await p.left(), market = new PublicKey(u!.launch.market);
    p.w.warp((p.w.market(market).maxStaleness as bigint) + 10n); p.w.send([startWindDown(p.env.percolator, { market })]).must(); expect((await p.press({ resume: u!.launch.record })).stage).toBe(ENDED_BUFFERED); expect((await readBuffers(p.c, p.creator.publicKey)).map((b) => b.pool.market.toBase58())).toContain(u!.launch.market); expect(p.notes()).toEqual([]);
  }, 60_000);
});

describe.skipIf(!SDK)("a launch begun by the version of the app before this one (its market has no pool yet)", () => {
  /** what that version left behind: record, market and LaunchMarket in one transaction, keys of their own, and a note */
  const old = async (p: P) => {
    const relay = Keypair.generate(), keys = { record: Keypair.generate(), market: Keypair.generate(), receipt: Keypair.generate() }, plan = await planRehearsal(p.c, p.env, { creator: p.creator.publicKey, keys, relay: relay.publicKey, maxOi: 5n * TU });
    expect(p.put(plan.instructions, [p.creator, keys.record, keys.market])).toBe("ok"); invalidateReads(); const record = keys.record.publicKey.toBase58(), note = { record, market: keys.market.publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", relay: relaySeedOf(relay), at: 1, until: 1 };
    keepPending(p.store, p.c.dep.launcher.cfg, p.creator.publicKey, note); expect(keysOf(note)).toBeNull(); return note;
  };
  it("is finished as before: its buffer goes in with its price, once", async () => {
    const p = await people(), n = await old(p); expect((await p.left())[0]!.state).toMatchObject({ stage: "market", buffered: false }); const r = await p.press({ resume: n.record });
    expect(r.stage).toBe("ready"); expect(p.sent).toEqual(["set its price and insurance fund", "open the market"]); expect(p.usdc()).toBe(HAS - LP - DEFAULT_BUFFER);
  }, 60_000);
  it("and when somebody spoiled its pool, nothing goes in, and it says so", async () => { const p = await people(), n = await old(p); const s = await strike(p); expect([s.pool, s.spoil]).toEqual(["ok", "ok"]); expect((await p.press({ resume: n.record })).stage).toBe(BUFFER_SPOILT); expect(p.usdc()).toBe(HAS); }, 60_000);
});
