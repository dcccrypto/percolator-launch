// @vitest-environment node
/** launch#4240, found and written by 0x-SquidSol: Finish launch, when the token's price has stopped since the launch was left. On the real programs. The second block: the price is back, or stops in the last moment. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SendTransactionError, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { getTransactionDecoder } from "@solana/kit";
import { startWindDown } from "@percolator/lean";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, pendingLaunches, type TokenStage } from "@/lib/engine/addons/token-launch";
import { PRICE_GONE, TOO_LOW } from "@/lib/engine/addons/token-launch/flow";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { MAX_TX_BYTES, NO_PRICE_YET, openTradingFlow, planWireSize } from "@/lib/engine/addons/views/enable";
import { readFeedAccount } from "@/lib/feeds/client";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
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
  const labels: string[] = [], pushFeed = await import(/* @vite-ignore */ `${SDK}/src/companions/pushfeed.ts`);
  const put = (plan: any) => {
    labels.push(plan.label);
    const tx = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...plan.instructions); tx.sign(creator, ...plan.signers);
    const r = w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as never); if (typeof r.err === "function" && r.err()) throw new Error(`svm err: ${r.err()} ${r.meta().logs().slice(-3).join(" | ")}`);
    return "sig";
  };
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t }, store = memoryLaunchStore();
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { w, x, pushFeed, conn: full, fctx, creator, bal, labels, put, wallet, store, args };
}
/** a transaction of somebody else that leaves the block hash alone: not w.send, that one ends it, and with it what is signed already */
const aside = (h: Awaited<ReturnType<typeof setup>>, ixs: TransactionInstruction[], signers: Keypair[]) => {
  const tx = new Transaction({ feePayer: h.creator.publicKey, recentBlockhash: h.w.svm.latestBlockhash() }).add(...ixs); tx.sign(h.creator, ...signers);
  const r = h.w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as never) as any; if (typeof r.err === "function" && r.err()) throw new Error(`aside: ${r.err()} ${r.meta().logs().slice(-2).join(" ")}`);
};
/** the guardian stops the token's feed, or lets it go on: while it is stopped its price reads 0, and the relay refuses with 973 */
const pause = (h: Awaited<ReturnType<typeof setup>>, on = true) => aside(h, [h.pushFeed.setPause(h.w.addons.pushFeed, { signer: h.w.feedAdmin.publicKey, feeds: [h.x.source], on })], [h.w.feedAdmin]);
/** the feed's own accounts: what it says now */
const feedOf = async (h: Awaited<ReturnType<typeof setup>>) => readFeedAccount((await h.conn.getAccountInfo(h.x.source))!.data, BigInt(h.w.slot))!;
/** the token falls (or rises) to this price, and the price a market follows goes after it, a tenth a minute */
const goesTo = async (h: Awaited<ReturnType<typeof setup>>, to: bigint) => { let r = await feedOf(h); for (let i = 0; i < 300 && r.limPrice !== to; i++) { h.w.warp(140n); h.w.post(h.x, to); r = await feedOf(h); } expect(r).toMatchObject({ limPrice: to, paused: false }); };
const PRICE_NOW = 100n * U + 37n;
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
  const PRICE = PRICE_NOW;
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
  it.each([[false], [true]])("the server names another feed, one that runs, and the market's own is stopped: the launch waits for its own (it comes back: %s)", async (back) => {
    const h = await setup(); let clock = 1_000, named = h.x.source, naps = 0, asked = 0; const feed = vi.fn(async () => ({ status: "ready" as const, feed: named.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
    const base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; if (back && ++naps >= 3) { if (naps === 3) pause(h, false); h.w.warp(2n); h.w.post(h.x, PRICE); } }, now: () => clock };
    await launchTokenFlow({ ...base, sender: async ({ plan }: any) => h.put(plan), onStage: stopAt("open") } as never, h.args).catch(() => {}); naps = 0; feed.mockClear();
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(); h.w.warp(9_100n); h.w.post(h.x, PRICE);
    const read = h.conn.getAccountInfo.bind(h.conn), runs = await read(h.x.source); named = Keypair.generate().publicKey; h.conn.getAccountInfo = async (k: PublicKey, ...o: unknown[]) => (k.equals(named) ? runs : read(k, ...o)); pause(h);
    const said = await launchTokenFlow({ ...base, sender: async ({ plan }: any) => { asked++; return h.put(plan); } } as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => e.message), paid = (before - (await h.bal())) / U;
    expect(feed).toHaveBeenCalled(); if (back) { expect(said).toBe("ready"); expect(paid).toBe(1_000n); expect(naps).toBeGreaterThan(2); } else { expect(said).not.toBe("ready"); expect(asked).toBe(0); expect(paid).toBe(0n); expect(clock).toBeGreaterThan(180_000); }
  }, 60_000);
});

/** the first two written by the attacker's seat of round 5: the last approval stays open for an hour. The app's own runPlan, sendPlan and sendTx; the node refuses what has an old block hash */
describe.skipIf(!SDK)("every way to an open market: the money goes in with a price that is alive, or not at all", () => {
  const relayOf = (p: { relay: number[] }) => Keypair.fromSeed(Uint8Array.from(p.relay)).publicKey;
  const hide = (h: Awaited<ReturnType<typeof setup>>, key: PublicKey) => { const read = h.conn.getAccountInfo.bind(h.conn); h.conn.getAccountInfo = async (k: PublicKey, ...o: unknown[]) => (k.equals(key) ? null : read(k, ...o)); };
  /** `late`: the slots that pass before the opening is signed (one at a time) or sent (signed together) */
  const world = async (at: TokenStage | null, together: boolean, late: bigint, /** the node does not show the price step */ behind = false, /** slots between the market and its price step */ gap = 0n, /** what else happens at that moment */ then?: (h: Awaited<ReturnType<typeof setup>>) => void, /** and before it all */ start?: (h: Awaited<ReturnType<typeof setup>>) => Promise<void>) => {
    const h = await setup(); await start?.(h); let clock = 1_000, stage = "", waited = false; const markets: PublicKey[] = [], sizes: number[] = [], landed = new Set<string>(), refused = new Map<string, Error>(), feed = vi.fn(async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
    const base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; }, now: () => clock };
    if (at) await launchTokenFlow({ ...base, sender: async ({ plan }: any) => h.put(plan), onStage: stopAt(at) } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0], before = await h.bal(), wait = (newHash: boolean) => { if (stage !== "open" || waited) return; waited = true; h.w.warp(late); then?.(h); if (newHash) h.w.svm.expireBlockhash(); };
    const bad = (m: string) => new SendTransactionError({ action: "send", signature: "", transactionMessage: `Transaction simulation failed: ${m}`, logs: [] });
    Object.assign(h.conn, { rpcEndpoint: "https://api.devnet.solana.com", getSlot: async () => Number(h.w.slot), getBlockTime: async () => Math.floor(Date.now() / 1000), isBlockhashValid: async (b: string) => ({ value: b === h.w.svm.latestBlockhash() }),
      simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 300_000 } }), getSignatureStatuses: async (l: string[]) => ({ value: l.map((x) => (landed.has(x) ? { confirmationStatus: "confirmed", err: null } : null)) }),
      sendRawTransaction: async (b: Uint8Array) => { if (together) wait(false); const t = Transaction.from(b); if (t.recentBlockhash !== h.w.svm.latestBlockhash()) throw bad("Blockhash not found");
        const id = bs58.encode(t.signature!), was = refused.get(id); if (was) throw was; // a node tests it again; this one keeps what it refused as "sent already"
        const r = h.w.svm.sendTransaction(getTransactionDecoder().decode(b) as never) as any; if (typeof r.err === "function" && r.err()) { const code = /custom program error: (0x[0-9a-f]+)/.exec(r.meta().logs().slice().reverse().join(" "))?.[1], no = bad(code ? `Error processing Instruction 0: custom program error: ${code}` : "failed"); refused.set(id, no); throw no; }
        sizes.push(b.length); landed.add(id); const k = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]?.market; if (k) markets[0] = new PublicKey(k); return id; } });
    if (behind) hide(h, relayOf(p!));
    const sign = async (t: Transaction) => { t.partialSign(h.creator); return t; };
    const wallet = { publicKey: h.creator.publicKey, signTransaction: async (t: Transaction) => { wait(true); return sign(t); }, ...(together ? { signAllTransactions: async (l: Transaction[]) => Promise.all(l.map(sign)) } : {}) };
    const said = await launchTokenFlow({ ...base, wallet, onStage: (x: string) => { if (x === "price" && stage !== x) h.w.warp(gap); stage = x; } } as never, { ...h.args, ...(p ? { resume: new PublicKey(p.record) } : {}) }).then((x) => x.state.stage as string, (e: Error) => e.message);
    return { h, said, waited, sizes, spent: (before - (await h.bal())) / U, market: markets[0] };
  };
  const BUFFER = DEFAULT_BUFFER / U;
  for (const together of [false, true]) for (const at of [null, "price", ...(together ? [] : ["open"])] as (TokenStage | null)[]) {
    const way = `${at ? `left before "${at}", finished` : "a new launch"}, ${together ? "signed together" : "one approval at a time"}`, first = at ? 0n : BUFFER;
    it(`${way}: the price dies before the last one`, async () => {
      const r = await world(at, together, 9_100n); expect(r.waited).toBe(true); expect(r.spent).toBe(first); expect(r.said).toBe(PRICE_GONE);
    }, 60_000);
    it(`${way}: at once, also in the slot of the price step, it opens`, async () => {
      const r = await world(at, together, 0n); expect(r.said).toBe("ready"); expect(r.spent).toBe(first + 1_000n); expect(Math.max(...r.sizes)).toBeLessThanOrEqual(MAX_TX_BYTES);
    }, 60_000);
  }
  /** round 9, T1: "This token's price source cannot be used. Pick another token." to somebody whose market and stake are there */
  it.each([[null, false], [null, true], ["price", false], ["price", true], ["open", false]] as const)("the token's feed is stopped by hand before the last one (left before: %s, signed together: %s): nothing goes in, and Finish launch goes on later", async (at, together) => {
    const r = await world(at, together, 0n, false, 0n, (h) => pause(h)); expect(r.waited).toBe(true); expect(r.spent).toBe(at ? 0n : BUFFER); expect(r.said).toBe(PRICE_GONE);
  }, 60_000);
  it("stopped before the price step, and still stopped at the next press: both say that the market is there; let go on, it opens", async () => {
    const h = await setup(); let clock = 1_000, stopped = false; const feed = async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] });
    const base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; }, now: () => clock, sender: async ({ plan }: any) => { if (stopped) pause(h); stopped = false; return h.put(plan); } };
    await launchTokenFlow({ ...base, onStage: stopAt("price") } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(), press = () => launchTokenFlow(base as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => friendlyRpcError(e));
    stopped = true; expect(await press()).toBe(PRICE_GONE);
    const again = await press(); expect(again).toContain("Your market and insurance stake are there. Press Finish launch later."); expect(again).not.toContain("another token"); expect(await h.bal()).toBe(before);
    pause(h, false); h.w.warp(2n); h.w.post(h.x, PRICE_NOW); expect(await press()).toBe("ready"); expect((before - (await h.bal())) / U).toBe(1_000n);
  }, 60_000);
  /** round 10, U1 and U2: the relay says 973 for this one too, and the price is fresh: "not fresh right now, press Finish launch in a minute" was not so, and a new launch paid its stake in first */
  it("the feed is live and under a cent a unit: a new launch pays for no market and no stake; when the price is higher it opens", async () => {
    const h = await setup(); let clock = 1_000; const feed = async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }), d = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; }, now: () => clock, sender: async ({ plan }: any) => h.put(plan) };
    const before = await h.bal(), press = () => launchTokenFlow(d as never, h.args).then((x) => x.state.stage as string, (e: Error) => friendlyRpcError(e)); await goesTo(h, 9_999n);
    expect(await press()).toBe(TOO_LOW); expect(h.labels).toEqual([]); expect(await h.bal()).toBe(before); expect(pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)).toEqual([]);
    await goesTo(h, 10_000n); expect(await press()).toBe("ready"); expect((before - (await h.bal())) / U).toBe(1_000n + BUFFER);
  }, 110_000);
  it("... a launch that was left before its price: it says that the market and the stake are there, whether the price was too low already or fell under it in the last moment; when it is higher it opens", async () => {
    const h = await setup(); let clock = 1_000, falls = false; const feed = async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] });
    const d = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sleep: async (ms: number) => { clock += ms; }, now: () => clock, sender: async ({ plan }: any) => { if (falls) { falls = false; await goesTo(h, 9_900n); } return h.put(plan); } };
    await launchTokenFlow({ ...d, onStage: stopAt("price") } as never, h.args).catch(() => {}); const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(), press = () => launchTokenFlow(d as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => friendlyRpcError(e));
    const said = "The token's price is too low for a market to start on. Your market and insurance stake are there. Press Finish launch later. Launching again makes a second market and pays again.";
    await goesTo(h, 10_100n); falls = true; expect(await press()).toBe(said); expect(falls).toBe(false); expect(h.labels.at(-1)).toMatch(/price/); const sent = h.labels.length; expect(await press()).toBe(said); expect(h.labels).toHaveLength(sent); expect(await h.bal()).toBe(before);
    await goesTo(h, 12_000n); expect(await press()).toBe("ready"); expect((before - (await h.bal())) / U).toBe(1_000n);
  }, 110_000);
  it.each([true, false])("... and where the opening brings the first price of all (its price step was in the slot of the market, and does nothing there; signed together: %s): the same words", async (together) => {
    const drop = (h: Awaited<ReturnType<typeof setup>>) => { h.w.warp(140n); aside(h, h.w.pushers.map((k: Keypair, i: number) => h.pushFeed.post(h.w.addons.pushFeed, { pusher: k.publicKey, set: h.w.set.publicKey, keyIdx: i, entries: [{ feed: h.x.source, price: 9_900n, conf: 0n, pubTime: h.w.time, policyTag: h.pushFeed.policyTagOf(h.w.policy) }] })), h.w.pushers); };
    const r = await world(null, together, 0n, false, 0n, drop, (h) => goesTo(h, 10_100n)); expect(r.waited).toBe(true); expect(r.said).toMatch(/^The token's price is too low for a market to start on\. Your market and insurance stake are there\./); expect(r.spent).toBe(BUFFER); expect(r.h.w.market(r.market!).markPrice).toBe(0n);
  }, 110_000);
  it("the feed is stopped by hand, opened from the market's own page: no money moves, and it does not say to pick another token", async () => {
    const h = await setup(), base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed: async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }), sleep: async () => {}, sender: async ({ plan }: any) => h.put(plan) };
    await launchTokenFlow({ ...base, onStage: stopAt("open") } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(); pause(h);
    const said = await openTradingFlow(base as never, { market: new PublicKey(p.market), record: new PublicKey(p.record), creator: h.creator.publicKey, lpAmount: 1_000n * U, spreadBps: 150n }).then((x) => x.state.stage as string, (e: Error) => friendlyRpcError(e));
    expect(said).toBe("The price source has no price right now that this market can use. No money moved. Try again later."); expect(await h.bal()).toBe(before);
  }, 60_000);
  it.each([[null, false], [null, true], ["price", false], ["price", true]] as const)("a slot between the market and its price step (left before: %s, signed together: %s): it opens at the feed's price, not at none", async (at, together) => {
    const r = await world(at, together, 0n, false, 1n); expect(r.said).toBe("ready"); const m = r.h.w.market(r.market!); expect(m.markPrice).toBe(100n * U + 37n); expect(m.statusName).toBe("Active");
  }, 60_000);
  it("the price step landed and the node does not show it yet: it opens all the same", async () => { const r = await world("price", false, 0n, true); expect(r.said).toBe("ready"); expect(r.spent).toBe(1_000n); }, 60_000);
  it("the market's own page before the price step, with a stranger's SOL at the address of its price account: that is no price, and nothing is sent", async () => {
    const h = await setup(), base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed: async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }), sleep: async () => {}, sender: async ({ plan }: any) => h.put(plan) };
    await launchTokenFlow({ ...base, onStage: stopAt("price") } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(), sent = h.labels.length; h.w.fund(relayOf(p)); expect(await h.conn.getAccountInfo(relayOf(p))).not.toBeNull();
    await expect(openTradingFlow(base as never, { market: new PublicKey(p.market), record: new PublicKey(p.record), creator: h.creator.publicKey, lpAmount: 1_000n * U, spreadBps: 150n })).rejects.toThrow(NO_PRICE_YET);
    expect(h.labels).toHaveLength(sent); expect(await h.bal()).toBe(before);
  }, 60_000);
  it.each([[9_100n, 0n], [2n, 1_000n]])("opened from the market's own page, %s slots after its price: %s USDC", async (slots, goes) => {
    const h = await setup(), base = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed: async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }), sleep: async () => {}, sender: async ({ plan }: any) => h.put(plan) };
    await launchTokenFlow({ ...base, onStage: stopAt("open") } as never, h.args).catch(() => {});
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, before = await h.bal(); h.w.warp(slots);
    const end = await openTradingFlow(base as never, { market: new PublicKey(p.market), record: new PublicKey(p.record), creator: h.creator.publicKey, lpAmount: 1_000n * U, spreadBps: 150n }).then((x) => x.state.stage as string, (e: Error) => e.message);
    expect((before - (await h.bal())) / U).toBe(goes); if (goes) expect(end).toBe("ready"); else expect(end).toContain("the token's price is not fresh right now, so no money moved. Try again in a minute (300)");
  }, 60_000);
});
