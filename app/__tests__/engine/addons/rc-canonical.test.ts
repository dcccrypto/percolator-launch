// @vitest-environment node
/**
 * The network allows one RiskController cfg per market and creator, at an address made from the two. The app reads the launch record's creator, takes the cfg at that
 * address (or one the deployment lists) and looks at nothing else that names the market.
 * Fixtures: real RC cfg / MarketRecord / market bytes (the SDK reads and checks those itself); portfolios are tags resolved by the mocked parsePortfolio.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invalidateReads } from "@/lib/engine/poll";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

const store = vi.hoisted(() => ({ objs: new Map<string, unknown>() }));
const objOf = (b: Buffer) => store.objs.get(b.subarray(0, 24).toString().replace(/\0+$/, ""));
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, parsePortfolio: (b: Buffer) => objOf(b) };
});
import { companions, MktOff } from "@percolator/lean";
import { readMarketItems, closedMarketsOf, listIncomplete } from "@/lib/engine/addons/views/read";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import { discoverRiskCfg } from "@/lib/engine/addons/views/rc";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { rcCfgBytes, marketBytes } from "./rc-bytes";
import { withClock } from "../helpers/clock";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const { riskController: RC, launcher } = companions;
const P = { percolator: k(), dex: k(), rc: k(), launcher: k(), launcherCfg: k(), creator: k(), mallory: k() };

type Row = { key: PublicKey; owner: PublicKey; data: Buffer };
let rows: Row[] = [];
const tagged = (tag: string, size: number, owner: PublicKey, obj: unknown) => {
  const key = k(), data = Buffer.alloc(size); data.write(tag, 0);
  rows.push({ key, owner, data }); store.objs.set(tag, obj); return key;
};
let n = 0;
const world = () => {
  rows = []; store.objs.clear(); n = 0;
  const market = k(), data = marketBytes({ marketId: 1n, dex: P.dex });
  for (const [at, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, 1000n], [MktOff.maxMoveBps, 5n], [MktOff.maxStaleness, 600n], [MktOff.imBps, 1000n], [MktOff.mmBps, 500n], [MktOff.tradeFeeBps, 10n], [MktOff.minMm, U]] as const) data.writeBigUInt64LE(v, at);
  rows.push({ key: market, owner: P.percolator, data });
  const pf = { capital: 5000n * U, totalLockedMm: 0n, legs: [] };
  return { market, pf };
};
let W = world();
/** a real RC cfg account bound to `market`, at the address the program gives it (market, creator); `at`: somewhere else (the program never makes such an account) */
const addCfg = (creator: PublicKey, o: { market?: PublicKey; pf?: typeof W.pf; at?: PublicKey } = {}) => {
  const market = o.market ?? W.market;
  const lp = tagged(`lp${n++}`, 904, P.percolator, o.pf ?? W.pf);
  const b = rcCfgBytes({ percolator: P.percolator, dex: P.dex, market, lpPortfolio: lp, lpAuth: creator });
  // dials as in views-ui.test (a cfg with zero dials divides by zero in the limits view)
  [[240, 10_000n], [248, 5_000n], [256, 200n], [264, 20n], [272, 200n], [280, 2000n], [288, 5_000_000_000n], [296, 20_000_000_000n], [304, 100_000_000_000n], [312, 500n], [320, 1000n], [328, 2000n],
    [336, 12n], [344, 500n], [360, 200n], [368, 100n], [424, 216_000n], [432, 200_000_000n], [456, 500n]].forEach(([at, v]) => b.writeBigUInt64LE(v as bigint, at as number));
  const key = o.at ?? RC.deriveRiskCfg(P.rc, market, creator)[0]; rows.push({ key, owner: P.rc, data: b }); return key;
};
const addRecord = (creator: PublicKey, o: { cfg?: PublicKey; verified?: number; market?: PublicKey } = {}) => {
  const b = Buffer.alloc(launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = o.verified ?? 1;
  (o.cfg ?? P.launcherCfg).toBuffer().copy(b, 8); (o.market ?? W.market).toBuffer().copy(b, 40); creator.toBuffer().copy(b, 72); b.writeBigUInt64LE(1n, 104);
  const key = k(); rows.push({ key, owner: P.launcher, data: b });
  // a market of the Launcher pays its fees to its record
  const m = rows.find((r) => r.key.equals(o.market ?? W.market) && r.owner.equals(P.percolator));
  if (m) launcher.deriveSplitPda(P.launcher, key)[0].toBuffer().copy(m.data, MktOff.rewardRecipient);
};
const byKey = () => new Map(rows.map((r) => [r.key.toBase58(), r]));
const info = (r?: Row) => (r ? { data: r.data, owner: r.owner, executable: false, lamports: 1, rentEpoch: 0 } : null);
const matches = (r: Row, filters: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] = []) => filters.every((f) =>
  (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))));
const ctx = () => {
  const idx = byKey();
  const conn = {
    getAccountInfo: async (a: PublicKey) => info(idx.get(a.toBase58())),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(withClock((x) => info(idx.get(x.toBase58())), 1040)),
    getSlot: async () => 1040,
    getProgramAccounts: async (p: PublicKey, o: { filters?: never[] }) => rows.filter((r) => r.owner.equals(p) && matches(r, o.filters)).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, getMarkets: async () => [], findAccount: async () => null };
  return { conn, lean, dep: { risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.launcherCfg } } } as unknown as AddonsContext;
};
const itemOf = async () => (await readMarketItems(ctx(), null)).find((i) => i.address.equals(W.market))!;
beforeEach(() => { W = world(); invalidateReads(); }); // a new world: the shared scans of the previous one are stale

describe("the Market limits read takes the one controller of the market's creator", () => {
  it("0 cfgs: no risk cfg", async () => {
    addRecord(P.creator);
    const it0 = await itemOf();
    expect(it0.riskCfg).toBeNull();
    expect(it0.trading?.stage).toBe("no-risk");
  });
  it("the pool's account is read with its market, not taken from the scan that is shared for a minute", async () => {
    addRecord(P.creator); const cfg = addCfg(P.creator), row = rows.find((r) => r.key.equals(cfg))!;
    const was = (await itemOf()).limitsInput!.cfg.spreadBps, scan = row.data;
    row.data = Buffer.from(scan); for (let at = 240; at < 380; at += 8) if (scan.readBigUInt64LE(at) === was) row.data.writeBigUInt64LE(was + 1n, at); // a fill, a moment later: no action of this page, so the scan stays
    const c = ctx(), list = c.conn.getProgramAccounts.bind(c.conn); let scans = 0; (c.conn as unknown as Record<string, unknown>).getProgramAccounts = (...a: Parameters<typeof list>) => { scans++; return list(...a); };
    const now = (await readMarketItems(c, null)).find((i) => i.address.equals(W.market))!;
    expect(scans).toBe(0); expect(now.limitsInput!.cfg.spreadBps).toBe(was + 1n);
  });
  it("the creator's cfg: selected, with its liquidity authority", async () => {
    addRecord(P.creator);
    const good = addCfg(P.creator);
    const it0 = await itemOf();
    expect(it0.riskCfg?.equals(good)).toBe(true);
    expect(it0.lpAuth?.equals(P.creator)).toBe(true);
    expect(it0.limits).not.toBeNull();
    expect(it0.trading?.stage).toBe("ready");
  });
  it("a pool with a closing date carries the chain's clock of this read; one without a notice does not ask for it", async () => {
    addRecord(P.creator); const cfg = addCfg(P.creator), row = rows.find((r) => r.key.equals(cfg))!, end = (v: bigint) => { row.data[6] |= 0x80; row.data.writeBigUInt64LE(v, 200); row.data.writeBigUInt64LE(0x31765f4b434f4c50n, 216); row.data.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); };
    end(1_799_000_000n); expect((await itemOf()).lock).toEqual({ end: 1_799_000_000n, now: 1_800_000_000n });
    invalidateReads(); end(0xffffffffffffffffn); expect((await itemOf()).lock).toEqual({ end: null });
  });
  it("a cfg that names the market from another address is not looked at, whether it is listed before or after the creator's", async () => {
    for (const first of [true, false]) {
      W = world(); invalidateReads(); addRecord(P.creator);
      const bad = () => addCfg(P.mallory, { at: k() });
      if (first) bad();
      const good = addCfg(P.creator);
      if (!first) bad();
      const it0 = await itemOf();
      expect(it0.riskCfg?.equals(good)).toBe(true);
    }
  });
  it("only such a cfg exists: nothing is selected for trading, the market shows as not open", async () => {
    addRecord(P.creator);
    addCfg(P.mallory, { at: k() });
    addCfg(P.mallory); // at mallory's own address: a real address, but not the creator's
    const it0 = await itemOf();
    expect(it0.riskCfg).toBeNull();
    expect(it0.limits).toBeNull();
    expect(it0.trading?.stage).toBe("no-risk");
  });
  it("a market with no launcher record: its cfg is NOT used unless the deployment lists it (audit B-1)", async () => {
    const only = addCfg(P.mallory);
    expect((await readMarketItems(ctx(), null)).find((i) => i.address.equals(W.market))).toBeUndefined();
    invalidateReads();
    const c = ctx();
    (c.dep as { risk: { cfgs?: PublicKey[] } }).risk.cfgs = [only];
    expect((await readMarketItems(c, null)).find((i) => i.address.equals(W.market))!.riskCfg?.equals(only)).toBe(true);
  });
});

describe("discoverRiskCfg (the opening flow's read) takes only the creator's address", () => {
  it("another wallet's cfg beside it: the creator's", async () => {
    addRecord(P.creator);
    addCfg(P.mallory); const good = addCfg(P.creator);
    expect((await discoverRiskCfg(ctx(), W.market))?.address.equals(good)).toBe(true);
  });
  it("only another wallet's cfg: null, so it cannot block the creator's opening", async () => {
    addRecord(P.creator);
    addCfg(P.mallory);
    expect(await discoverRiskCfg(ctx(), W.market)).toBeNull();
  });
});

describe("a closed market does not take the whole list down, and its liquidity is still reachable (ui-lp-exit-min-1222; old #4089 r2 F4, r3 F1/F2, r4 F4)", () => {
  it("account gone: left out of the list, the others still listed, and named with the cfg and lpAuth that may still hold money", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const gone = k(); const goneCfg = addCfg(P.creator, { market: gone }); addRecord(P.creator, { market: gone });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(items.some((i) => i.address.equals(gone))).toBe(false);
    expect(items.find((i) => i.address.equals(W.market))!.riskCfg).not.toBeNull();
    const c = closedMarketsOf(items).find((x) => x.market.equals(gone))!;
    expect(c.riskCfg!.equals(goneCfg)).toBe(true); expect(c.lpAuth!.equals(P.creator)).toBe(true); expect(c.creator!.equals(P.creator)).toBe(true);
    expect(c.holds).toBe(true); // 5000 USDC in its liquidity account
    // the list a page gets is the provider's reordered copy: it still names the closed market (the creator's Withdraw row hangs on it)
    expect(closedMarketsOf(withStaleMarkets(items))).toEqual(closedMarketsOf(items));
  });
  it("a failed read of the market list stays marked on the list the pages get", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const good = await readMarketItems(ctx(), null);
    expect(listIncomplete(withStaleMarkets(good))).toBe(false);
    const c = ctx(); (c.lean as unknown as { getMarkets: () => Promise<never> }).getMarkets = async () => { throw new Error("429"); };
    const bad = await readMarketItems(c, null);
    expect(listIncomplete(bad)).toBe(true);
    expect(listIncomplete(withStaleMarkets(bad))).toBe(true);
  });
  it("a closed market whose liquidity account is empty is marked as holding nothing (folded on the page); a non-empty one holds", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const empty = k(); addCfg(P.creator, { market: empty, pf: { ...W.pf, capital: 0n } }); addRecord(P.creator, { market: empty });
    const one = k(); addCfg(P.creator, { market: one, pf: { ...W.pf, capital: 7n } }); addRecord(P.creator, { market: one });
    const c = closedMarketsOf(await readMarketItems(ctx(), null));
    expect(c.find((x) => x.market.equals(empty))!.holds).toBe(false);
    expect(c.find((x) => x.market.equals(one))!.holds).toBe(true);
  });
  it("a closed market whose liquidity account is not on the network at all holds nothing", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const none = k(); addCfg(P.creator, { market: none }); addRecord(P.creator, { market: none });
    const lpKey = new PublicKey(rows.filter((r) => r.owner.equals(P.rc)).at(-1)!.data.subarray(104, 136));
    rows = rows.filter((r) => !r.key.equals(lpKey));
    const items = await readMarketItems(ctx(), null);
    expect(closedMarketsOf(items).find((x) => x.market.equals(none))!.holds).toBe(false);
  });
  it("only lamports sent to the closed market's address (system-owned): still closed, the others still listed", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const gone = k(); addCfg(P.creator, { market: gone }); addRecord(P.creator, { market: gone });
    rows.push({ key: gone, owner: PublicKey.default, data: Buffer.alloc(0) });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(closedMarketsOf(items).some((x) => x.market.equals(gone))).toBe(true);
  });
  it("closed in place (Core-owned, magic overwritten, parseMarket throws): same", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const dead = k(); rows.push({ key: dead, owner: P.percolator, data: Buffer.alloc(424) });
    addCfg(P.creator, { market: dead }); addRecord(P.creator, { market: dead });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(items.some((i) => i.address.equals(dead))).toBe(false);
    expect(closedMarketsOf(items).some((x) => x.market.equals(dead))).toBe(true);
  });
  it("a closed market with a launcher record but no cfg is named with riskCfg null; another creator's closed market keeps its own creator; undefined list -> []", async () => {
    addCfg(P.creator); addRecord(P.creator);
    const gone = k(); addRecord(P.mallory, { market: gone });
    const items = await readMarketItems(ctx(), null);
    const c = closedMarketsOf(items).find((x) => x.market.equals(gone))!;
    expect(c.riskCfg).toBeNull(); expect(c.creator!.equals(P.mallory)).toBe(true); expect(c.holds).toBe(false);
    expect(closedMarketsOf(undefined)).toEqual([]);
  });
});

describe("the read an opening press decides on", () => {
  const read = (tokens: () => Promise<{ value: { amount: string } }> = async () => ({ value: { amount: "7000000" } })) => {
    const c = ctx() as unknown as { conn: Record<string, unknown>; lean: { deployment: Record<string, unknown> } };
    c.conn.getTokenAccountBalance = tokens; c.lean.deployment.quoteMint = k();
    return readEnableChain(c as unknown as AddonsContext, W.market, P.creator);
  };
  it("a controller whose LP account the node does not show is a late answer, never an empty market (the controller and the funded account land together)", async () => {
    addCfg(P.creator);
    expect(await read()).toMatchObject({ stage: "ready", lpEquity: 5000n * U, walletBalance: 7n * U });
    rows = rows.filter((r) => !r.data.subarray(0, 2).equals(Buffer.from("lp")));
    await expect(read()).rejects.toThrow(/has not shown this market's vault yet, so nothing was sent/);
  });
  it("only a missing token account is an empty wallet; a read that failed is an error", async () => {
    expect((await read(async () => { throw new Error("Invalid param: could not find account"); })).walletBalance).toBe(0n);
    await expect(read(async () => { throw new Error("429 Too Many Requests"); })).rejects.toThrow("429");
  });
});
