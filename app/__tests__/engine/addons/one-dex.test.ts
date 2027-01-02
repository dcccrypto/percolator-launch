// @vitest-environment node
/** The app knows ONE dex, the one of its deployment. Anybody can make another on the same programs, with a token of their own and somebody else's name on what is in it. */
import { expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { INS_POOL_SIZE, MAGIC, MODULE_INS_RECEIPT_SIZE, MktOff, deriveInsPool } from "@percolator/lean";
import * as SDK from "@percolator/lean";
const h = vi.hoisted(() => ({ found: [] as unknown[], read: 0 }));
vi.mock("@percolator/lean", async (o) => { const x = await o<{ companions: { poolOrders: object } }>(); return { ...x, companions: { ...x.companions, poolOrders: { ...x.companions.poolOrders, findSeats: async () => h.found, readSeat: async () => { h.read++; throw new Error("busy"); } } } }; });
import { readBuffers } from "@/lib/engine/addons/buffer";
import { readLeft } from "@/lib/engine/addons/my-money";
import { planSettleOthers, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { readFunds } from "@/lib/engine/addons/views/stake";
import { rcCfgBytes, marketBytes, portfolioBytes } from "./rc-bytes";

const k = () => Keypair.generate().publicKey, core = k(), module = k(), risk = k(), owner = k(), quoteMint = k(), U = 1_000_000n;
/** one loss buffer with 100 USDC of `owner` in dex `dex`, on a chain that answers what is there */
function chain(dex: PublicKey) {
  const market = k(), [pool] = deriveInsPool(module, market, 0n, 150n, 1), receipt = k(), accounts = new Map<string, { owner: PublicKey; data: Buffer }>();
  const p = Buffer.alloc(INS_POOL_SIZE); p.writeUInt32LE(MAGIC.INS_POOL, 0); p[5] = 1; p.writeBigUInt64LE(100n * U, 16); core.toBuffer().copy(p, 24); dex.toBuffer().copy(p, 56); market.toBuffer().copy(p, 88); quoteMint.toBuffer().copy(p, 120); p.writeBigUInt64LE(150n, 152); p.writeBigUInt64LE(1n, 160);
  const r = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); r.writeUInt32LE(MAGIC.INS_RECEIPT, 0); r.writeBigUInt64LE(100n * U, 8); pool.toBuffer().copy(r, 16); owner.toBuffer().copy(r, 48);
  const m = marketBytes({ marketId: 1n, dex }); m.writeBigUInt64LE(100n * U, (MktOff as Record<string, number>).buffer);
  const clock = Buffer.alloc(40); clock.writeBigUInt64LE(1_000n, 0);
  accounts.set(pool.toBase58(), { owner: module, data: p }).set(receipt.toBase58(), { owner: module, data: r }).set(market.toBase58(), { owner: core, data: m }).set(SYSVAR_CLOCK_PUBKEY.toBase58(), { owner: k(), data: clock });
  const get = (x: PublicKey) => { const a = accounts.get(x.toBase58()); return a ? { ...a, lamports: 1, executable: false } : null; };
  const conn = { getProgramAccounts: async (prog: PublicKey) => (prog.equals(module) ? [{ pubkey: receipt, account: get(receipt) }] : []), getMultipleAccountsInfo: async (l: PublicKey[]) => l.map(get), getAccountInfo: async (x: PublicKey) => get(x), rpcEndpoint: "x" };
  return { conn, accounts, market };
}
const ctxOf = (conn: unknown, dex: PublicKey) => ({ conn, dep: { risk: { program: risk } }, lean: { deployment: { programs: { percolator: core, insuranceModule: module }, dex, quoteMint } } }) as never;

it("control: the buffer in the page's own dex is found", async () => {
  const dex = k(), c = chain(dex);
  const d = Buffer.alloc((SDK as unknown as { DEX_SIZE?: number }).DEX_SIZE ?? 512); d.writeUInt32LE(MAGIC.DEX, 0); c.accounts.set(dex.toBase58(), { owner: core, data: d });
  const got = await readBuffers(ctxOf(c.conn, dex), owner); expect(got.map((s) => s.worth)).toEqual([100n * U]);
});
it("money in any other dex of the same programs is not ours: no buffer, no seat is shown, and nothing is said to be unread", async () => {
  const c = chain(k()); let unread = 0; expect(await readBuffers(ctxOf(c.conn, k()), owner, () => { unread++; })).toEqual([]); expect(unread).toBe(0);
  const at = (dex: PublicKey) => ({ address: k(), rcfg: k(), portfolio: k(), pool: { market: k(), cfg: k(), dex }, asked: false, forced: false }), now = k();
  h.found = [at(k())]; expect(await readLeft(ctxOf(c.conn, now), owner, new Set())).toEqual({ left: [], unread: 0 }); expect(h.read).toBe(0);
  h.found = [at(now)]; expect(await readLeft(ctxOf(c.conn, now), owner, new Set())).toEqual({ left: [], unread: 1 }); expect(h.read).toBe(1); // control: one of ours is looked at
});
it("a pool in another dex is refused before anything is worked out for it", async () => {
  const other = k(), now = k(), market = k(), lp = k(), cfg = k(), rows = new Map([[cfg.toBase58(), { owner: risk, data: rcCfgBytes({ percolator: core, dex: other, market, lpPortfolio: lp, lpAuth: owner }) }], [market.toBase58(), { owner: core, data: marketBytes({ marketId: 1n, dex: other }) }], [lp.toBase58(), { owner: core, data: portfolioBytes({ dex: other, owner: k(), capital: 500n * U }) }]]);
  const conn = { getAccountInfo: async (x: PublicKey) => rows.get(x.toBase58()) ?? null, getMultipleAccountsInfo: async (l: PublicKey[]) => l.map((x) => rows.get(x.toBase58()) ?? null) };
  expect((await readLiquidity(ctxOf(conn, other), { cfgAddress: cfg, wallet: owner })).book?.capital).toBe(500n * U); // control: seen from its own dex
  await expect(readLiquidity(ctxOf(conn, now), { cfgAddress: cfg, wallet: owner })).rejects.toThrow();
  await expect(planSettleOthers(ctxOf(conn, now), { cfgAddress: cfg, wallet: owner })).rejects.toThrow(); await expect(planEndMarket(ctxOf(conn, now), { cfgAddress: cfg, wallet: owner })).rejects.toThrow();
});
it("the insurance fund of a market in another dex is none of this site's: it is not listed, and not said to be unread", async () => {
  /** the market names its fund */ const named = (c: ReturnType<typeof chain>) => { const [pool] = [...c.accounts].find(([, a]) => a.owner.equals(module) && a.data.length === INS_POOL_SIZE)!; new PublicKey(pool).toBuffer().copy(c.accounts.get(c.market.toBase58())!.data, (MktOff as Record<string, number>).bufferAuth); return { ...c, pool }; };
  const c = named(chain(k())), ctx = (dex: PublicKey) => ctxOf(c.conn, dex); expect(await readFunds(ctx(k()), [c.market])).toEqual({ funds: [], unread: 0 });
  const dex = k(), own = named(chain(dex)), got = await readFunds(ctxOf(own.conn, dex), [own.market]); expect(got.unread).toBe(0); expect(got.funds.map((f) => f.money)).toEqual([100n * U]); // control
  own.accounts.delete(own.pool); expect(await readFunds(ctxOf(own.conn, dex), [own.market])).toEqual({ funds: [], unread: 1 }); // control: one of ours that is not read is said
});
