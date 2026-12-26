// @vitest-environment node
/** The markets move to another dex (NEXT_PUBLIC_LEAN_MOVED). What of a wallet's money in the earlier dex does the app still find? */
import { expect, it } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { INS_POOL_SIZE, MAGIC, MODULE_INS_RECEIPT_SIZE, MktOff, DEX_SIZE, DexOff, PflOff, deriveInsPool, parseDex, companions } from "@percolator/lean";
import * as SDK from "@percolator/lean";
import { readBuffers } from "@/lib/engine/addons/buffer";
import { readElsewhere } from "@/lib/engine/addons/my-money";
import { readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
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
it("INVARIANT: the buffer in an earlier dex is found too (its money can always be asked back)", async () => {
  const earlier = k(), now = k(), c = chain(earlier);
  const got = await readBuffers(ctxOf(c.conn, now), owner); // no error either: the page shows nothing at all
  expect(got.length).toBe(1);
});
it("INVARIANT: the creator's liquidity in an earlier dex can be read for a withdrawal", async () => {
  const earlier = k(), now = k(), market = k(), lp = k(), cfg = k(), rows = new Map([[cfg.toBase58(), { owner: risk, data: rcCfgBytes({ percolator: core, dex: earlier, market, lpPortfolio: lp, lpAuth: owner }) }], [market.toBase58(), { owner: core, data: marketBytes({ marketId: 1n, dex: earlier }) }], [lp.toBase58(), { owner: core, data: portfolioBytes({ dex: earlier, owner: k(), capital: 500n * U }) }]]);
  const conn = { getAccountInfo: async (x: PublicKey) => rows.get(x.toBase58()) ?? null, getMultipleAccountsInfo: async (l: PublicKey[]) => l.map((x) => rows.get(x.toBase58()) ?? null) };
  expect((await readLiquidity(ctxOf(conn, earlier), { cfgAddress: cfg, wallet: owner })).book?.capital).toBe(500n * U); // control: seen from its own dex
  const r = await readLiquidity(ctxOf(conn, now), { cfgAddress: cfg, wallet: owner }).then((s) => s.book?.capital, (e: Error) => e.message);
  expect(r).toBe(500n * U);
});
void companions; void DEX_SIZE;
it("a buffer in a dex of somebody's own token is not money: it is left out, and nothing is said to be unread", async () => {
  const theirs = k(), now = k(), c = chain(theirs), d = Buffer.alloc(DEX_SIZE); d.writeUInt32LE(MAGIC.DEX, 0); k().toBuffer().copy(d, DexOff.quoteMint); c.accounts.set(theirs.toBase58(), { owner: core, data: d }); let unread = 0;
  expect(parseDex(d).quoteMint.equals(quoteMint)).toBe(false); expect(await readBuffers(ctxOf(c.conn, now), owner, () => { unread++; })).toEqual([]); expect(unread).toBe(0);
  quoteMint.toBuffer().copy(d, DexOff.quoteMint); expect(await readBuffers(ctxOf(c.conn, now), owner)).toHaveLength(1);
});
it("INVARIANT: the sum on the market list counts a pool in an earlier dex with what its open positions hold, as the portfolio does", async () => {
  const earlier = k(), now = k(), market = k(), lp = k(), cfg = k(), quote = Buffer.alloc(DEX_SIZE), data = rcCfgBytes({ percolator: core, dex: earlier, market, lpPortfolio: lp, lpAuth: owner });
  quote.writeUInt32LE(MAGIC.DEX, 0); quoteMint.toBuffer().copy(quote, DexOff.quoteMint); const book = portfolioBytes({ dex: earlier, owner: k(), capital: 500n * U }); book.writeBigUInt64LE(30n * U, PflOff.totalLockedMm);
  const rows = new Map([[cfg.toBase58(), { owner: risk, data }], [lp.toBase58(), { owner: core, data: book }], [earlier.toBase58(), { owner: core, data: quote }]]), get = (x: PublicKey) => { const a = rows.get(x.toBase58()); return a ? { ...a, lamports: 1, executable: false } : null; };
  const conn = { getAccountInfo: async (x: PublicKey) => get(x), getMultipleAccountsInfo: async (l: PublicKey[]) => l.map(get), getProgramAccounts: async (p: PublicKey) => (p.equals(risk) ? [{ pubkey: cfg, account: get(cfg) }] : []), rpcEndpoint: "x" };
  expect((await readElsewhere(ctxOf(conn, now), owner, new Set())).sum).toBe(530n * U);
});
