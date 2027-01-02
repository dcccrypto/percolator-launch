// @vitest-environment happy-dom
/**
 * The REAL readMarketItems into the REAL My markets page (council lpe1222-r1 F1, ported from seats/risk-b-probe.test.tsx).
 * A market whose launcher record is not verified must still list the money the connected wallet can withdraw (the flag only decides what is offered to others for trading).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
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
import { readMarketItems, closedMarketsOf } from "@/lib/engine/addons/views/read";
import { discoverRiskCfg } from "@/lib/engine/addons/views/rc";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { withClock } from "./helpers/clock";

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
  const market = tagged(`mkt${n++}`, 424, P.percolator, {
    markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n,
    imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: U, status: 0, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n });
  const pf = { capital: 5000n * U, totalLockedMm: 0n, legs: [] };
  return { market, pf };
};
let W = world();
/** a real RC cfg account bound to W.market */
const addCfg = (lpAuth: PublicKey, t0Slot: bigint, o: { market?: PublicKey; pf?: typeof W.pf } = {}) => {
  const pf = o.pf ?? W.pf;
  const lp = tagged(`lp${n++}`, 904, P.percolator, pf);
  const b = Buffer.alloc(RC.RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 8; // ORDERS_VERSION
  P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); (o.market ?? W.market).toBuffer().copy(b, 72); lp.toBuffer().copy(b, 104);
  lpAuth.toBuffer().copy(b, 136); lpAuth.toBuffer().copy(b, 168); lpAuth.toBuffer().copy(b, 200); b.writeBigUInt64LE(t0Slot, 352);
  // dials as in views-ui.test (a cfg with zero dials divides by zero in the limits view)
  [[232, 1n], [240, 10_000n], [248, 5_000n], [256, 200n], [264, 20n], [272, 200n], [280, 2000n], [288, 5_000_000_000n], [296, 20_000_000_000n], [304, 100_000_000_000n], [312, 500n], [320, 1000n], [328, 2000n],
    [336, 12n], [344, 500n], [360, 200n], [368, 100n], [424, 216_000n], [432, 200_000_000n], [456, 500n], [464, 2000n]].forEach(([o, v]) => b.writeBigUInt64LE(v as bigint, o as number));
  // the one controller a market can have, at the address of (market, creator); here the liquidity authority is the creator
  const key = RC.deriveRiskCfg(P.rc, o.market ?? W.market, lpAuth)[0]; rows.push({ key, owner: P.rc, data: b }); return key;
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

const page = vi.hoisted(() => ({ items: [] as unknown[], me: null as unknown }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: page.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: async () => ({ status: 2, statusName: "Resolved", recordsOpen: 0n, locked: false, destExists: true, destBalance: 0n, book: { address: page.me, capital: 5000000000n, lockedMm: 0n, positions: 0, pendingPnl: 0n, markets: [] } }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: page.items, lpWithdraw: async () => {}, lpResults: [], pressCount: 0, dismissLpResult: () => {}, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: page.me, quoteDecimals: 6, vault: null }),
}));
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
afterEach(cleanup);
const rowsShown = () => document.querySelectorAll('[data-testid^="lpw-row-"]').length;
const show = async (who: PublicKey) => { page.me = who; page.items = await readMarketItems(ctx(), null); render(<LeanMyMarkets />); await new Promise((r) => setTimeout(r, 50)); };
beforeEach(() => { W = world(); invalidateReads(); });
const setStatus = (s: number) => { const o = store.objs.get("mkt0") as { status: number }; o.status = s; };
describe("the wallet that can withdraw sees its markets whatever the launcher's verified flag says", () => {
  for (const [name, status] of [["ACTIVE", 0], ["WINDDOWN", 1], ["RESOLVED", 2]] as const) for (const verified of [1, 0]) it(`${name}, record.verified ${verified}, 5000 USDC of liquidity: one withdraw row, no 'not launched' text, no Enable box`, async () => {
    setStatus(status); addCfg(P.creator, 1n); addRecord(P.creator, { verified }); await show(P.creator);
    expect(rowsShown()).toBe(1); // the mocked readLiquidity gives one row for the cfg's panel
    expect(document.body.textContent).not.toMatch(/You have not launched a market yet/);
    expect(document.querySelector('[data-testid^="enable-"]')?.getAttribute("data-testid") ?? null).toBeNull();
  });
  it("a vault whose closing date has come: free by the chain's clock of the read, and an emptied one is not said to open again", async () => {
    for (const [capital, says] of [[5000n * U, /Closed\. All of it is free/], [0n, /This market has closed, and its vault is empty/]] as const) {
      W = world(); (store.objs.get("mkt0") as { marketId: bigint }).marketId = 1n; /* the number in the pool's bytes (addCfg): with another one its money is not read */ invalidateReads(); addRecord(P.creator); const cfg = addCfg(P.creator, 1n, { pf: { capital, totalLockedMm: 0n, legs: [] } }), b = rows.find((r) => r.key.equals(cfg))!.data;
      b[6] |= 0x80; b.writeBigUInt64LE(1_799_000_000n, 200); b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224);
      const c = ctx(), idx = byKey(); (c.conn as unknown as Record<string, unknown>).getMultipleAccountsInfo = async (ks: PublicKey[]) => ks.map(withClock((x) => info(idx.get(x.toBase58())), 1040));
      page.me = P.creator; page.items = await readMarketItems(c, null); render(<LeanMyMarkets />); await new Promise((r) => setTimeout(r, 50)); expect(document.body.textContent).toMatch(says); cleanup();
    }
  });
  it("another wallet sees neither (unverified or not)", async () => {
    setStatus(0); addCfg(P.creator, 1n); addRecord(P.creator, { verified: 0 }); await show(P.mallory);
    expect(rowsShown()).toBe(0); expect(document.body.textContent).toMatch(/You have not launched a market yet/);
  });
  it("an unverified market is still not 'created by' anyone in the item (it is not offered as a listed market)", async () => {
    setStatus(0); addCfg(P.creator, 1n); addRecord(P.creator, { verified: 0 }); page.items = await readMarketItems(ctx(), null);
    const it = (page.items as { creator: unknown; lpAuth?: PublicKey | null }[])[0]; expect(it.creator).toBeNull(); expect(it.lpAuth?.equals(P.creator)).toBe(true);
  });
  it("closed market, record.verified 0: still a card", async () => {
    const gone = k(); addCfg(P.creator, 2n, { market: gone }); addRecord(P.creator, { market: gone, verified: 0 }); rows = rows.filter((r) => !r.key.equals(W.market)); await show(P.creator);
    expect(closedMarketsOf(page.items as never).length).toBeGreaterThan(0); expect(rowsShown()).toBe(1);
  });
});
