/**
 * Any wallet can create a second RiskController cfg for a market (own lpAuth, own LP book). On a launcher market the creator's cfg (lpAuth == the
 * MarketRecord creator) is the canonical one: the app lists the others as non-canonical, warns, and never selects one for trading or for the Enable flow.
 * Fixtures: real RC cfg / MarketRecord bytes; Core accounts are tags resolved by the mocked parseMarket / parsePortfolio (as in market-limits-rpc-load).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invalidateReads } from "@/lib/engine/poll";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

const store = vi.hoisted(() => ({ objs: new Map<string, unknown>() }));
const objOf = (b: Buffer) => store.objs.get(b.subarray(0, 24).toString().replace(/\0+$/, ""));
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, parseMarket: (b: Buffer) => { const o = objOf(b); if (o instanceof Error) throw o; return o; }, parsePortfolio: (b: Buffer) => objOf(b) };
});
import { companions } from "@percolator/lean";
import { readMarketItems, closedMarketsOf, listIncomplete } from "@/lib/engine/addons/views/read";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import { discoverRiskCfg, surveyMarketRiskCfgs } from "@/lib/engine/addons/views/rc";
import { PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { AddonsContext } from "@/lib/engine/addons/context";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const { riskController: RC, launcher } = companions;
const P = { percolator: k(), dex: k(), rc: k(), launcher: k(), launcherCfg: k(), creator: k(), mallory: k() };

type Row = { key: PublicKey; owner: PublicKey; data: Buffer };
let rows: Row[] = [];
const tagged = (tag: string, size: number, owner: PublicKey, obj: unknown) => {
  const key = k(), data = Buffer.alloc(size); data.write(tag, 0); if (size >= 464) data.writeBigUInt64LE(PREM_ZERO, 352);
  rows.push({ key, owner, data }); store.objs.set(tag, obj); return key;
};
let n = 0;
const world = () => {
  rows = []; store.objs.clear(); n = 0;
  const market = tagged(`mkt${n++}`, 464, P.percolator, {
    markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n,
    imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: U, status: 0, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n });
  const pf = { capital: 5000n * U, totalLockedMm: 0n, legs: [] };
  return { market, pf };
};
let W = world();
/** a real RC cfg account bound to W.market */
const addCfg = (lpAuth: PublicKey, t0Slot: bigint, o: { market?: PublicKey; pf?: typeof W.pf } = {}) => {
  const pf = o.pf ?? W.pf;
  const lp = tagged(`lp${n++}`, 976, P.percolator, pf), rl = tagged(`rl${n++}`, 976, P.percolator, pf), rs = tagged(`rs${n++}`, 976, P.percolator, pf);
  const b = Buffer.alloc(RC.RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
  P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); (o.market ?? W.market).toBuffer().copy(b, 72); lp.toBuffer().copy(b, 104);
  lpAuth.toBuffer().copy(b, 136); lpAuth.toBuffer().copy(b, 168); lpAuth.toBuffer().copy(b, 200); b.writeBigUInt64LE(t0Slot, 352);
  // dials as in views-ui.test (a cfg with zero dials divides by zero in the limits view)
  [[232, 1n], [240, 10_000n], [248, 5_000n], [256, 200n], [264, 20n], [272, 200n], [280, 2000n], [288, 5_000_000_000n], [296, 20_000_000_000n], [304, 100_000_000_000n], [312, 500n], [320, 1000n], [328, 2000n],
    [336, 12n], [344, 500n], [360, 200n], [368, 100n], [424, 216_000n], [432, 200_000_000n], [456, 500n]].forEach(([o, v]) => b.writeBigUInt64LE(v as bigint, o as number));
  rl.toBuffer().copy(b, 464); rs.toBuffer().copy(b, 504);
  const key = k(); rows.push({ key, owner: P.rc, data: b }); return key;
};
const addRecord = (creator: PublicKey, o: { cfg?: PublicKey; verified?: number; market?: PublicKey } = {}) => {
  const b = Buffer.alloc(launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = o.verified ?? 1;
  (o.cfg ?? P.launcherCfg).toBuffer().copy(b, 8); (o.market ?? W.market).toBuffer().copy(b, 40); creator.toBuffer().copy(b, 72);
  rows.push({ key: k(), owner: P.launcher, data: b });
};
const byKey = () => new Map(rows.map((r) => [r.key.toBase58(), r]));
const info = (r?: Row) => (r ? { data: r.data, owner: r.owner, executable: false, lamports: 1, rentEpoch: 0 } : null);
const matches = (r: Row, filters: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] = []) => filters.every((f) =>
  (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))));
const ctx = () => {
  const idx = byKey();
  const conn = {
    getAccountInfo: async (a: PublicKey) => info(idx.get(a.toBase58())),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => info(idx.get(x.toBase58()))),
    getSlot: async () => 1040,
    getProgramAccounts: async (p: PublicKey, o: { filters?: never[] }) => rows.filter((r) => r.owner.equals(p) && matches(r, o.filters)).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, getMarkets: async () => [], findAccount: async () => null };
  return { conn, lean, dep: { risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.launcherCfg } } } as unknown as AddonsContext;
};
const itemOf = async () => (await readMarketItems(ctx(), null)).find((i) => i.address.equals(W.market))!;
beforeEach(() => { W = world(); invalidateReads(); }); // a new world: the shared scans of the previous one are stale

describe("the Market limits read selects the creator's risk cfg", () => {
  it("0 cfgs: no risk cfg, no warning", async () => {
    addRecord(P.creator);
    const it0 = await itemOf();
    expect(it0.riskCfg).toBeNull();
    expect(it0.riskCfgWarning).toBeNull();
  });
  it("1 cfg by the creator: selected, no warning", async () => {
    addRecord(P.creator);
    const good = addCfg(P.creator, 10n);
    const it0 = await itemOf();
    expect(it0.riskCfg?.equals(good)).toBe(true);
    expect(it0.riskCfgWarning).toBeNull();
    expect(it0.riskCfgOthers ?? []).toEqual([]);
  });
  it("hostile cfg created SECOND: still the creator's cfg, a plain warning, the hostile cfg listed with a reason", async () => {
    addRecord(P.creator);
    const good = addCfg(P.creator, 10n), bad = addCfg(P.mallory, 20n);
    const it0 = await itemOf();
    expect(it0.riskCfg?.equals(good)).toBe(true);
    expect(it0.riskCfgWarning).toBe("Another party also created a risk controller for this market. Trading on the creator's one.");
    expect(it0.riskCfgOthers).toHaveLength(1);
    expect(it0.riskCfgOthers![0].address.equals(bad)).toBe(true);
    expect(it0.riskCfgOthers![0].reason).toMatch(/not the market creator/);
  });
  it("hostile cfg created FIRST (and listed first by the node): the app does not pick it", async () => {
    addRecord(P.creator);
    const bad = addCfg(P.mallory, 5n), good = addCfg(P.creator, 50n);
    const it0 = await itemOf();
    expect(it0.riskCfg?.equals(good)).toBe(true);
    expect(it0.riskCfg?.equals(bad)).toBe(false);
    expect(it0.riskCfgWarning).toMatch(/Another party also created/);
  });
  it("only a hostile cfg exists: nothing is selected for trading, the market shows as 'not set up' for its creator, with the warning", async () => {
    addRecord(P.creator);
    addCfg(P.mallory, 5n);
    const it0 = await itemOf();
    expect(it0.riskCfg).toBeNull();
    expect(it0.limits).toBeNull();
    expect(it0.trading?.stage).toBe("no-risk");
    expect(it0.riskCfgWarning).toMatch(/not the creator's one/);
  });
  it("a market with no launcher record: its one cfg is NOT used unless the deployment lists it (audit B-1), and then without a warning", async () => {
    const only = addCfg(P.mallory, 5n);
    const un = await surveyMarketRiskCfgs(ctx(), W.market);
    expect(un.selected).toBeNull();
    expect(un.status).toBe("untrusted");
    const c = ctx();
    (c.dep as { risk: { cfgs?: PublicKey[] } }).risk.cfgs = [only];
    const listed = await surveyMarketRiskCfgs(c, W.market);
    expect(listed.selected?.address.equals(only)).toBe(true);
  });
});

describe("discoverRiskCfg (the Enable trading flow's read) never returns a non-canonical cfg of a launcher market", () => {
  it("hostile first, creator's second: the creator's", async () => {
    addRecord(P.creator);
    addCfg(P.mallory, 5n); const good = addCfg(P.creator, 50n);
    expect((await discoverRiskCfg(ctx(), W.market))?.address.equals(good)).toBe(true);
  });
  it("only a hostile cfg: null, so the creator can set up their own (the hostile one cannot block Enable trading)", async () => {
    addRecord(P.creator);
    addCfg(P.mallory, 5n);
    expect(await discoverRiskCfg(ctx(), W.market)).toBeNull();
  });
  it("the survey names every cfg", async () => {
    addRecord(P.creator);
    const bad = addCfg(P.mallory, 5n), good = addCfg(P.creator, 50n);
    const s = await surveyMarketRiskCfgs(ctx(), W.market);
    expect(s.status).toBe("canonical-with-others");
    expect(s.cfgs.map((c) => c.address.toBase58())).toEqual([good, bad].map((x) => x.toBase58()));
  });
});

describe("a closed market does not take the whole list down, and its liquidity is still reachable (ui-lp-exit-min-1222; old #4089 r2 F4, r3 F1/F2, r4 F4)", () => {
  it("account gone: left out of the list, the others still listed, and named with the cfg and lpAuth that may still hold money", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const gone = k(); const goneCfg = addCfg(P.creator, 2n, { market: gone }); addRecord(P.creator, { market: gone });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(items.some((i) => i.address.equals(gone))).toBe(false);
    expect(items.find((i) => i.address.equals(W.market))!.riskCfg).not.toBeNull();
    const c = closedMarketsOf(items).find((x) => x.market.equals(gone))!;
    expect(c.riskCfg!.equals(goneCfg)).toBe(true); expect(c.lpAuth!.equals(P.creator)).toBe(true); expect(c.creator!.equals(P.creator)).toBe(true);
    expect(c.holds).toBe(true); // 5000 USDC in each of the three accounts
    // the list a page gets is the provider's reordered copy: it still names the closed market (the creator's Withdraw row hangs on it)
    expect(closedMarketsOf(withStaleMarkets(items))).toEqual(closedMarketsOf(items));
  });
  it("a failed read of the market list stays marked on the list the pages get", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const good = await readMarketItems(ctx(), null);
    expect(listIncomplete(withStaleMarkets(good))).toBe(false);
    const c = ctx(); (c.lean as unknown as { getMarkets: () => Promise<never> }).getMarkets = async () => { throw new Error("429"); };
    const bad = await readMarketItems(c, null);
    expect(listIncomplete(bad)).toBe(true);
    expect(listIncomplete(withStaleMarkets(bad))).toBe(true);
  });
  it("a closed market whose three accounts are all empty is marked as holding nothing (folded on the page); one with a single non-empty account holds", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const empty = k(); addCfg(P.creator, 2n, { market: empty, pf: { ...W.pf, capital: 0n } }); addRecord(P.creator, { market: empty });
    const one = k(); addCfg(P.creator, 3n, { market: one, pf: { ...W.pf, capital: 0n } }); addRecord(P.creator, { market: one });
    // give the third account of `one` capital: its settlement short account is the only one with money
    const rows2 = rows.filter((r) => r.owner.equals(P.rc)); const cfgRow = rows2[rows2.length - 1]; const rsKey = new PublicKey(cfgRow.data.subarray(504, 536)); const rsRow = rows.find((r) => r.key.equals(rsKey))!;
    const tag = rsRow.data.subarray(0, 24).toString().replace(/\0+$/, ""); store.objs.set(tag, { ...W.pf, capital: 7n });
    const items = await readMarketItems(ctx(), null);
    const c = closedMarketsOf(items);
    expect(c.find((x) => x.market.equals(empty))!.holds).toBe(false);
    expect(c.find((x) => x.market.equals(one))!.holds).toBe(true);
  });
  it("a closed market whose portfolio accounts are not on the network at all holds nothing", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const none = k(); addCfg(P.creator, 2n, { market: none }); addRecord(P.creator, { market: none });
    const cfgRow = rows.filter((r) => r.owner.equals(P.rc)).at(-1)!;
    const keys = [104, 464, 504].map((o) => new PublicKey(cfgRow.data.subarray(o, o + 32)).toBase58());
    rows = rows.filter((r) => !keys.includes(r.key.toBase58()));
    const items = await readMarketItems(ctx(), null);
    expect(closedMarketsOf(items).find((x) => x.market.equals(none))!.holds).toBe(false);
  });
  it("only lamports sent to the closed market's address (system-owned): still closed, the others still listed", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const gone = k(); addCfg(P.creator, 2n, { market: gone }); addRecord(P.creator, { market: gone });
    rows.push({ key: gone, owner: PublicKey.default, data: Buffer.alloc(0) });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(closedMarketsOf(items).some((x) => x.market.equals(gone))).toBe(true);
  });
  it("closed in place (Core-owned, magic overwritten, parseMarket throws): same", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const dead = tagged("dead", 464, P.percolator, new Error("Market: bad magic"));
    addCfg(P.creator, 2n, { market: dead }); addRecord(P.creator, { market: dead });
    const items = await readMarketItems(ctx(), null);
    expect(items.some((i) => i.address.equals(W.market))).toBe(true);
    expect(items.some((i) => i.address.equals(dead))).toBe(false);
    expect(closedMarketsOf(items).some((x) => x.market.equals(dead))).toBe(true);
  });
  it("a closed market with a launcher record but no cfg is named with riskCfg null; another creator's closed market keeps its own creator; undefined list -> []", async () => {
    addCfg(P.creator, 1n); addRecord(P.creator);
    const gone = k(); addRecord(P.mallory, { market: gone });
    const items = await readMarketItems(ctx(), null);
    const c = closedMarketsOf(items).find((x) => x.market.equals(gone))!;
    expect(c.riskCfg).toBeNull(); expect(c.creator!.equals(P.mallory)).toBe(true); expect(c.holds).toBe(false);
    expect(closedMarketsOf(undefined)).toEqual([]);
  });
});
