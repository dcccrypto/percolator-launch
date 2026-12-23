// @vitest-environment happy-dom
/**
 * The REAL readMarketItems into the REAL My markets page (council lpe1222-r2 N4, ported from seats/risk-a-probe.test.tsx "launcher record scan fails once").
 * When the read of the launcher records (or of the market list) FAILS, the page says it could not load; it never says "You have not launched a market yet".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { invalidateReads } from "@/lib/engine/poll";
import { resetFeedCache } from "@/lib/feeds/client";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

const store = vi.hoisted(() => ({ objs: new Map<string, unknown>() }));
const objOf = (b: Buffer) => store.objs.get(b.subarray(0, 24).toString().replace(/\0+$/, ""));
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, parseMarket: (b: Buffer) => { const o = objOf(b); if (o instanceof Error) throw o; return o; }, parsePortfolio: (b: Buffer) => objOf(b) };
});
import { companions } from "@percolator/lean";
import { readMarketItems, closedMarketsOf } from "@/lib/engine/addons/views/read";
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
const FAIL = { launcher: false, markets: false }, TRUST: PublicKey[] = [];
const ctx = () => {
  const idx = byKey();
  const conn = {
    getAccountInfo: async (a: PublicKey) => info(idx.get(a.toBase58())),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => info(idx.get(x.toBase58()))),
    getSlot: async () => 1040,
    getProgramAccounts: async (p: PublicKey, o: { filters?: never[] }) => { if (FAIL.launcher && p.equals(P.launcher)) throw new Error("429 Too Many Requests"); return rows.filter((r) => r.owner.equals(p) && matches(r, o.filters)).map((r) => ({ pubkey: r.key, account: info(r)! })); },
  };
  const lean = { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, getMarkets: async () => { if (FAIL.markets) throw new Error("fetch failed"); return []; }, findAccount: async () => null };
  return { conn, lean, dep: { risk: { program: P.rc, cfgs: TRUST }, launcher: { program: P.launcher, cfg: P.launcherCfg } } } as unknown as AddonsContext;
};

const page = vi.hoisted(() => ({ items: [] as unknown[], me: null as unknown }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: page.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: async () => ({ status: 2, statusName: "Resolved", recordsOpen: 0n, locked: false, stays: null, destExists: true, destBalance: 0n, books: [{ src: 0, address: page.me, capital: 5000000000n, lockedMm: 0n, positions: 0, pendingPnl: 0n, legMarkets: [] }] }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: page.items, lpWithdraw: async () => {}, lpResults: [], pressCount: 0, dismissLpResult: () => {}, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: page.me, quoteDecimals: 6, vault: null }),
}));
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
afterEach(cleanup);
const rowsShown = () => document.querySelectorAll('[data-testid^="lpw-row-"]').length;
const show = async (who: PublicKey) => { page.me = who; page.items = await readMarketItems(ctx(), null); render(<LeanMyMarkets />); await new Promise((r) => setTimeout(r, 50)); };
beforeEach(() => { W = world(); invalidateReads(); FAIL.launcher = false; FAIL.markets = false; TRUST.length = 0; });
const setStatus = (s: number) => { const o = store.objs.get("mkt0") as { status: number }; o.status = s; };
const INCOMPLETE = '[data-testid="lean-my-markets-incomplete"]';
describe("a failed read is not 'you have not launched a market'", () => {
  it("the launcher-record scan fails and nothing else is known: 'Could not load', never 'You have not launched a market yet'", async () => {
    setStatus(0); addCfg(P.creator, 1n); addRecord(P.creator); FAIL.launcher = true; await show(P.mallory);
    expect(document.body.textContent).toMatch(/Could not load your markets/); expect(document.body.textContent).not.toMatch(/You have not launched a market yet/);
    expect(document.querySelector('[data-testid="lean-my-markets-empty"]')).toBeNull();
  });
  it("the market list read fails: the same", async () => {
    setStatus(0); addCfg(P.creator, 1n); addRecord(P.creator); FAIL.markets = true; await show(P.mallory);
    expect(document.body.textContent).toMatch(/Could not load your markets/); expect(document.body.textContent).not.toMatch(/You have not launched a market yet/);
  });
  it("the scan fails but the deployment lists the wallet's risk cfg, so its liquidity is found: the list is shown, with a note that it may be incomplete", async () => {
    setStatus(0); TRUST.push(addCfg(P.creator, 1n)); addRecord(P.creator); FAIL.launcher = true; await show(P.creator);
    expect(rowsShown()).toBe(1); expect(document.querySelector(INCOMPLETE)?.textContent).toMatch(/may be incomplete/); expect(document.body.textContent).not.toMatch(/You have not launched a market yet/);
  });
  it("the feed list cannot be read and this wallet's record may be a user token's market: 'Could not load', never 'You have not launched a market yet'", async () => {
    addRecord(P.creator, { verified: 0 }); resetFeedCache(); window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    try { await show(P.creator); } finally { vi.unstubAllGlobals(); resetFeedCache(); }
    expect(document.body.textContent).toMatch(/Could not load your markets/); expect(document.body.textContent).not.toMatch(/You have not launched a market yet/);
  });
  it("the scan works: a wallet with no market is told so, and nobody sees the 'could not load' notices", async () => {
    setStatus(0); addCfg(P.creator, 1n); addRecord(P.creator); await show(P.mallory);
    expect(document.body.textContent).toMatch(/You have not launched a market yet/); expect(document.body.textContent).not.toMatch(/Could not load your markets/); expect(document.querySelector(INCOMPLETE)).toBeNull();
    cleanup(); invalidateReads(); await show(P.creator); expect(document.querySelector(INCOMPLETE)).toBeNull(); expect(rowsShown()).toBe(1);
  });
});
