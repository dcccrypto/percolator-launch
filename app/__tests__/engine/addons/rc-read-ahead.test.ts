// @vitest-environment node
/** ux-speed-1223: a trade/close press reads its accounts in ONE batch first (readAhead); the first plan builds from it, a re-plan reads afresh. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { companions, deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { readAhead, rcTradeFlow, __clearCfgShapesForTest } from "@/lib/engine/addons/views/rc";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { rcCfgBytes, portfolioBytes, marketBytes } from "./rc-bytes";
import { withClock } from "../helpers/clock";

const RC = companions.riskController;
const k = () => Keypair.generate().publicKey;
// the public manifest was written before the rewrite: this SDK only needs to be told the rule set
const deployment = deploymentFromManifest({ ...JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "manifest.public.json"), "utf8")), coreRules: "rewrite-v1", propAmm: Keypair.generate().publicKey.toBase58() });
const SLOT = 239;
const rcProg = k(), cfgAddr = k(), mkt = k(), lp = k();
const percolator = deployment.programs.percolator, dex = deployment.dex;
const cfgBytes = () => rcCfgBytes({ percolator, dex, market: mkt, lpPortfolio: lp });

const holderOwner = k(), holderKey = k(), otherKey = k();
const holderBytes = () => portfolioBytes({ dex, owner: holderOwner, capital: 5n, places: [{ market: mkt, marketId: 1n }] });

/** an in-memory chain (the holder's account, another wallet's, the market, the LP, the RC cfg); counts every read the app makes, by method */
function world(opts: { gmaFails?: boolean } = {}) {
  const calls: { m: string; keys: string[] }[] = [];
  const accts = new Map<string, { data: Buffer; owner: PublicKey }>([
    [cfgAddr.toBase58(), { data: cfgBytes(), owner: rcProg }],
    [holderKey.toBase58(), { data: holderBytes(), owner: percolator }],
    [otherKey.toBase58(), { data: portfolioBytes({ dex, owner: k() }), owner: percolator }],
    [mkt.toBase58(), { data: marketBytes({ marketId: 1n, dex }), owner: percolator }],
    [lp.toBase58(), { data: portfolioBytes({ dex, owner: k() }), owner: percolator }],
  ]);
  const extra = { set: (key: string, data: Buffer) => accts.set(key, { data, owner: accts.get(key)?.owner ?? percolator }) };
  const nulls = new Set<string>();
  const lookup = async (key: PublicKey) => { if (nulls.has(key.toBase58())) return null; const e = accts.get(key.toBase58()); return e ? { ...e, lamports: 1, executable: false, rentEpoch: 0 } : null; };
  const conn = {
    getAccountInfo: async (key: PublicKey) => { calls.push({ m: "getAccountInfo", keys: [key.toBase58()] }); return lookup(key); },
    getMultipleAccountsInfo: async (ks: PublicKey[]) => { calls.push({ m: "getMultipleAccountsInfo", keys: ks.map((x) => x.toBase58()) }); if (opts.gmaFails) throw new Error("429"); return Promise.all(ks.map(withClock(lookup, SLOT))); },
    getSlot: async () => { calls.push({ m: "getSlot", keys: [] }); return SLOT; },
  } as unknown as Connection;
  // (the inner getAccountInfo calls of the batch must not be counted as separate requests)
  const lean = new LeanAdapter(conn, deployment);
  const ctx = { conn, lean, dep: { risk: { program: rcProg } } } as unknown as AddonsContext;
  return { ctx, calls, extra, lean, nulls };
}
const holder = async () => ({ address: holderKey, data: { owner: holderOwner } });
const reqs = (calls: { m: string }[]) => calls.map((c) => c.m);

beforeEach(() => __clearCfgShapesForTest());

describe("readAhead", () => {
  it("first press of a market: two round trips (cfg + account + record + slot, then market + LP); the next press: one", async () => {
    const h = await holder(), { ctx, calls, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    const a1 = await readAhead(ctx, cfgAddr, h.data.owner);
    expect(a1.account?.equals(h.address)).toBe(true);
    expect(reqs(calls).filter((m) => m === "getMultipleAccountsInfo")).toHaveLength(2);
    const first = calls.find((c) => c.m === "getMultipleAccountsInfo")!;
    expect(first.keys).toContain(cfgAddr.toBase58()); expect(first.keys).toContain(h.address.toBase58());
    expect(first.keys).toContain(RC.deriveTakerRec(rcProg, cfgAddr, h.address)[0].toBase58()); // the wallet's coverage record rides along
    expect(calls.some((c) => c.m === "getSlot")).toBe(true);
    expect(calls.filter((c) => c.m === "getMultipleAccountsInfo")[1].keys.sort()).toEqual([mkt, lp].map((x) => x.toBase58()).sort());
    calls.length = 0;
    const a2 = await readAhead(ctx, cfgAddr, h.data.owner);
    expect(reqs(calls).filter((m) => m === "getMultipleAccountsInfo")).toHaveLength(1);
    expect(calls.find((c) => c.m === "getMultipleAccountsInfo")!.keys).toEqual(expect.arrayContaining([cfgAddr, h.address, mkt, lp].map((x) => x.toBase58())));
    expect(a2.account?.equals(h.address)).toBe(true);
  });
  it("what the flow then reads is answered from the batch: no further requests for the cfg, market, LP, slot or the account", async () => {
    const h = await holder(), { ctx, calls, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    await readAhead(ctx, cfgAddr, h.data.owner); calls.length = 0;
    calls.length = 0;
    const b = await readAhead(ctx, cfgAddr, h.data.owner); const n0 = calls.length; // the batch itself
    const c = b.ctx.conn;
    await c.getAccountInfo(cfgAddr); await c.getAccountInfo(mkt); await c.getAccountInfo(lp); await c.getMultipleAccountsInfo([mkt, lp]); await c.getSlot();
    await b.ctx.lean.client.getPortfolio(h.address);
    expect(calls.length).toBe(n0);
  });
  it("a hint that is not this wallet's account is not used (the same check findAccount makes)", async () => {
    const h = await holder(), other = { address: otherKey };
    const { ctx, lean } = world();
    lean.rememberAccount(h.data.owner, other.address);
    expect((await readAhead(ctx, cfgAddr, h.data.owner)).account).toBeNull();
    lean.rememberAccount(h.data.owner, k()); // not an account at all
    expect((await readAhead(ctx, cfgAddr, h.data.owner)).account).toBeNull();
    lean.rememberAccount(h.data.owner, cfgAddr); // an existing account that is not a portfolio
    expect((await readAhead(ctx, cfgAddr, h.data.owner)).account).toBeNull();
  });
  it("a portfolio of this owner on ANOTHER dex is not used (the dex check)", async () => {
    const h = await holder(), { ctx, extra, lean } = world();
    const raw = holderBytes();
    const at = raw.indexOf(deployment.dex.toBuffer()); expect(at).toBeGreaterThanOrEqual(0);
    k().toBuffer().copy(raw, at); extra.set(h.address.toBase58(), raw);
    lean.rememberAccount(h.data.owner, h.address);
    expect((await readAhead(ctx, cfgAddr, h.data.owner)).account).toBeNull();
  });
  it("no verified account (null answer, foreign, none): the PLAIN context comes back, so nothing from the batch (a null account answer, an older mark) reaches the plan", async () => {
    const h = await holder(), { ctx, nulls, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    nulls.add(h.address.toBase58());   // a node answering "no such account" for it
    const r = await readAhead(ctx, cfgAddr, h.data.owner);
    expect(r.account).toBeNull(); expect(r.ctx).toBe(ctx);
    const none = await readAhead(ctx, cfgAddr, k());  // no hint at all
    expect(none.account).toBeNull(); expect(none.ctx).toBe(ctx);
  });
  it("every press reads afresh: a market that changed between two presses is seen by the second", async () => {
    const h = await holder(), { ctx, extra, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    const first = await readAhead(ctx, cfgAddr, h.data.owner);
    const bytes1 = Buffer.from((await first.ctx.conn.getAccountInfo(cfgAddr))!.data);
    const changed = cfgBytes(); changed.writeBigUInt64LE(123456789n, 200); extra.set(cfgAddr.toBase58(), changed);
    const second = await readAhead(ctx, cfgAddr, h.data.owner);
    const bytes2 = Buffer.from((await second.ctx.conn.getAccountInfo(cfgAddr))!.data);
    expect(bytes1.equals(bytes2)).toBe(false);
    expect(bytes2.readBigUInt64LE(200)).toBe(123456789n);
  });
  it("a failing batch is not an error: the account is still verified with plain reads", async () => {
    const h = await holder(), { ctx, lean } = world({ gmaFails: true });
    lean.rememberAccount(h.data.owner, h.address);
    const a = await readAhead(ctx, cfgAddr, h.data.owner);
    expect(a.account?.equals(h.address)).toBe(true);
  }, 10_000);
  it("anything unexpected (a context without the pieces) falls back to the plain context", async () => {
    const bare = { conn: {}, lean: {}, dep: {} } as unknown as AddonsContext;
    const a = await readAhead(bare, cfgAddr, k());
    expect(a.ctx).toBe(bare); expect(a.account).toBeNull();
  });
});

describe("the flows use it", () => {
  const mkDeps = (ctx: AddonsContext, owner: PublicKey, sender: unknown): AddonFlowDeps => ({ ctx, wallet: { publicKey: owner } as never, sender: sender as never, sleep: async () => {} });
  it("rcTradeFlow: the limits read and the FIRST plan get the press's batch; a re-plan after a transient refusal gets the live context", async () => {
    const h = await holder(), { ctx, calls, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    const seen: AddonsContext[] = [];
    const read = vi.fn(async (c: AddonsContext) => { seen.push(c); return { marketAddress: mkt, input: { cfg: { market: mkt }, taker: { signed: 5n, recSigned: 5n }, market: { markPrice: 1n }, nowSlot: 1n, lpEquity: 0n, lpSigned: 0n, lpLock: null } as never }; });
    const plan = vi.fn(async (c: AddonsContext) => { seen.push(c); return { label: "t", signers: [], instructions: [] }; });
    let sends = 0;
    const sender = vi.fn(async () => { if (sends++ === 0) throw Object.assign(new Error("custom program error: 0x7e"), {}); return "sig"; }); // 126 oracleSameSlot: transient
    await rcTradeFlow(mkDeps(ctx, h.data.owner, sender), { cfgAddress: cfgAddr, buys: false, qty: 1n, reduceOnly: true, told: true }, { read: read as never, plan: plan as never });
    expect(seen).toHaveLength(3);                       // limits read, first plan, second plan
    expect(seen[0]).not.toBe(ctx); expect(seen[1]).toBe(seen[0]);   // the batch's context
    expect(seen[2]).toBe(ctx);                          // the re-plan: live reads
    expect(reqs(calls).filter((m) => m === "getMultipleAccountsInfo").length).toBeLessThanOrEqual(2);
    // sending goes over the ORIGINAL connection, never the batch's
    for (const c of sender.mock.calls as unknown as { connection: unknown }[][]) expect(c[0].connection).toBe(ctx.conn);
  });
  it("an opening order whose relay cfg is unknown (a relay scan runs before the plan): even the first plan reads live", async () => {
    const h = await holder(), { ctx, lean } = world();
    lean.rememberAccount(h.data.owner, h.address);
    const seen: AddonsContext[] = [];
    const read = vi.fn(async (c: AddonsContext) => { seen.push(c); return { marketAddress: mkt, input: { cfg: { market: mkt, spreadBps: 100n, utilMaxBps: 200n }, taker: { signed: 0n, recSigned: 0n }, market: { markPrice: 1n, tradeFeeBps: 10n, liqFeeBps: 50n, imBps: 1_000n, mmBps: 500n, minMm: 1_000n, fundingCfg: 0n }, nowSlot: 1n, lpEquity: 0n, lpSigned: 0n, lpLock: null } as never }; });
    const plan = vi.fn(async (c: AddonsContext) => { seen.push(c); return { label: "t", signers: [], instructions: [] }; });
    const sender = vi.fn(async () => "sig");
    // relayCfg omitted = scan; the limit price is given so the open is not refused for lack of a quote; the halt scan may throw (no relay in this fixture): then the open is refused, so stub it out
    const live = { ...ctx, dep: { ...ctx.dep, feedRelay: null } } as AddonsContext;
    await rcTradeFlow(mkDeps(live, h.data.owner, sender), { cfgAddress: cfgAddr, buys: true, qty: 1n, limitPx: 5n }, { read: read as never, plan: plan as never }).catch(() => {});
    expect(plan).toHaveBeenCalledTimes(1);
    expect(seen[1]).toBe(live);   // the plan did not get the limits read's batch context (seen[0] is the read's)
    expect(seen[0]).not.toBe(live);
  });
});
