// @vitest-environment node
/** No press in this app ends a market: no plan holds Core's StartWindDown, and the send step refuses one. On an old price Close is the plain reduce-only close, after price and age were said. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { MktOff, PflOff, LegOff, MAGIC, PORTFOLIO_SIZE, MARKET_SIZE, companions } from "@percolator/lean";
const h = vi.hoisted(() => ({ sent: [] as { instructions: { data: Uint8Array }[] }[] }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: never) => { h.sent.push(a); return "sig"; } }));
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { sendPlan } from "@/lib/engine/send";
import { planRcExit, closeRcPositionFlow, rcTradeFlow, RC_CFG_SIZE, __clearCfgShapesForTest } from "@/lib/engine/addons/views/rc";

const U = 1_000_000n, LONG = 1, SHORT = 2, LIMIT = 200n, MAXQ = (1n << 64n) - 1n, k = () => Keypair.generate().publicKey;
const P = { core: k(), dex: k(), lp: k(), rxL: k(), rxS: k(), rc: k(), mint: k() }, cfg = k(), owner = k(), account = k();
let w: { market: PublicKey; side: number; mine: bigint; poolSide: number; pool: bigint; age: bigint; last: bigint; status: number; raw: bigint };
const portfolio = (side: number, raw: bigint, who: PublicKey) => {
  const b = Buffer.alloc(PORTFOLIO_SIZE), l = PflOff.headerSize; b.writeUInt32LE(MAGIC.PORTFOLIO, 0); P.dex.toBuffer().copy(b, PflOff.dex); who.toBuffer().copy(b, PflOff.owner); b.writeBigUInt64LE(1_000n * U, PflOff.capital);
  if (raw) { b[l + LegOff.active] = 1; b[l + LegOff.side] = side; b.writeBigUInt64LE(1n, l + LegOff.marketId); w.market.toBuffer().copy(b, l + LegOff.market); b.writeBigUInt64LE(raw, l + LegOff.rawBasis); } return b;
};
const market = () => {
  const b = Buffer.alloc(MARKET_SIZE), oi = 20n * U; b.writeUInt32LE(MAGIC.MARKET, 0); b[MktOff.status] = w.status; b.writeBigUInt64LE(1n, MktOff.marketId); P.dex.toBuffer().copy(b, MktOff.dex);
  for (const [at, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, w.last], [MktOff.maxStaleness, LIMIT], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi * w.raw], [MktOff.rawBasisShort, oi * w.raw], [MktOff.adlLong, 1_000_000_000n / w.raw], [MktOff.adlShort, 1_000_000_000n / w.raw]] as const) b.writeBigUInt64LE(v, at);
  return b;
};
const bytesOf = (a: PublicKey) => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1, executable: false, rentEpoch: 0 });
  if (a.equals(cfg)) { const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; [P.core, P.dex, w.market, P.lp].forEach((x, i) => x.toBuffer().copy(b, 8 + 32 * i)); P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504); return of(b, P.rc); }
  return a.equals(account) ? of(portfolio(w.side, w.mine, owner), P.core) : a.equals(P.lp) ? of(portfolio(w.poolSide, w.pool, k()), P.core) : a.equals(w.market) ? of(market(), P.core) : null;
};
const conn = { getAccountInfo: async (a: PublicKey) => bytesOf(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(bytesOf), getSlot: async () => Number(w.last + w.age), getProgramAccounts: async () => [] };
const ctx = { conn, lean: { deployment: { programs: { percolator: P.core }, dex: P.dex, quoteMint: P.mint }, accountHint: () => null, findAccount: async () => ({ address: account }), isTransientError: (c: number | null) => c === 106 || c === 122, explainError: () => "refused",
  client: { getPortfolio: async () => ({ legs: [] }), vaultAccounts: async () => ({ mint: P.mint, vault: k(), tokenProgram: k() }) } }, dep: { risk: { program: P.rc }, feedRelay: null } } as unknown as AddonsContext;
/** one press; `refuse`: the codes the chain answers the sends with, one after the other (the last one stays) */
let tries = 0;
const press = (told: boolean, refuse: number[] = [], after?: () => void) => {
  tries = 0; const sender = async (a: Parameters<typeof sendPlan>[0]) => { const c = refuse[Math.min(tries++, refuse.length - 1)]; if (c) { after?.(); throw new Error(`custom program error: 0x${c.toString(16)}`); } return sendPlan(a); };
  return closeRcPositionFlow({ ctx, wallet: { publicKey: owner }, sleep: async () => {}, sender } as unknown as AddonFlowDeps, { cfgAddress: cfg, told }).then(() => "sent", (e: Error) => e.message);
};
const ops = () => h.sent.map((s) => s.instructions.map((i) => i.data[0]).join());
beforeEach(() => { h.sent = []; __clearCfgShapesForTest(); w = { market: k(), side: LONG, mine: 5n * U, poolSide: SHORT, pool: 8n * U, age: 5_000n, last: 10_000n, status: 0, raw: 1n }; });

describe("the send step", () => {
  const send = (...instructions: TransactionInstruction[]) => sendPlan({ connection: conn as never, wallet: { publicKey: owner } as never, plan: { label: "x", signers: [], instructions } });
  const ix = (...data: number[]) => new TransactionInstruction({ programId: P.core, keys: [{ pubkey: w.market, isSigner: false, isWritable: true }], data: Buffer.from(data) });
  it("refuses a transaction with a wind-down anywhere in it, before the wallet is asked", async () => { for (const l of [[ix(14)], [ix(10), ix(14), ix(13)]]) await expect(send(...l)).rejects.toThrow("This would end the market for everyone. The app does not do that. Nothing was sent."); expect(h.sent).toEqual([]); });
  it("lets everything else through, also an amount or an op that has a 14 in it", async () => { await send(ix(13), ix(10), ix(1, 14), ix(6, 14, 0, 0)); expect(ops()).toEqual(["13,10,1,6"]); });
});

describe("the close plan", () => {
  const plan = async (x: object = {}) => planRcExit(ctx, { owner, account, cfgAddress: cfg, ...x });
  it.each([[0n, LONG], [LIMIT, SHORT], [LIMIT + 1n, LONG], [LIMIT + 1n, SHORT], [5_000n, LONG], [5_000_000n, SHORT]])("price age %s, side %s: whatever the pool holds, all or a part: reduce-only trade, no wind-down", async (age, side) => {
    w.age = age; w.side = side;
    for (const pool of [0n, 1n, 3n * U, 5n * U, 8n * U]) for (const poolSide of [LONG, SHORT]) for (const qty of [undefined, 1n, U]) {
      Object.assign(w, { pool, poolSide }); const p = await plan({ qty }); expect(p.steps.map((s) => s.op)).toEqual(["trade"]);
      const d = Buffer.from(p.instructions[0]!.data); expect([p.instructions.length, d[0], d[3], d.readBigUInt64LE(8), d.readBigUInt64LE(16)]).toEqual([1, 1, 1, qty ?? MAXQ, 0n]);
    }
  });
  it("on a live price it is what the client itself plans, byte for byte", async () => {
    w.age = LIMIT; const p = await plan({ topUp: false }), [rcPda] = companions.riskController.deriveRcPda(P.rc, cfg);
    const c = await companions.riskExit.buildFullExit(conn as never, { program: P.rc, cfg, percolator: P.core, dex: P.dex, market: w.market, lpPortfolio: P.lp, rxLong: P.rxL, rxShort: P.rxS, rcPda, holderPortfolio: account, holderOwner: owner });
    expect(p.instructions).toEqual(c.ixs);
  });
  it("dust that auto-deleveraging left on an old price: only the clear (op 13)", async () => { Object.assign(w, { raw: 2n, mine: 1n }); expect((await plan()).instructions.map((i) => i.data[0])).toEqual([13]); });
});

describe("a press of Close on an old price", () => {
  it("the page said it: the plain close is sent, once", async () => { expect(await press(true)).toBe("sent"); expect(ops()).toEqual(["1"]); });
  it("the page did not know yet: the first press says price and age and sends nothing, the second one sends", async () => {
    expect(await press(false)).toBe("The last price, $100, is 33 min old. A close is based on it, unless a newer one lands first. Nothing was sent. Press Close again to send it."); expect(ops()).toEqual([]);
    expect(await press(false)).toBe("sent"); expect(ops()).toEqual(["1"]);
    w.last += 1n; expect(await press(false)).toMatch(/^The last price/); // another price is another thing to be told
  });
  it.each([106, 107, 108, 1031, 1027])("the chain refuses it (%s): age, what to try, position unchanged; no size, no USDC; few tries", async (code) => {
    expect(await press(true, [code])).toBe("This close was refused: the market's price is 33 min old. Try a smaller size in the order ticket, or again when a new price arrives. Your position is unchanged."); expect(tries).toBeLessThanOrEqual(4); expect(ops()).toEqual([]);
  });
  it("122 (another market needs its refresh) is still tried again", async () => { expect(await press(true, [122, 0])).toBe("sent"); expect(tries).toBe(2); });
  it("the position is gone meanwhile (1023), or a price came in: not this sentence", async () => { expect(await press(true, [1023])).not.toMatch(/old|unchanged/); expect(await press(true, [107], () => { w.age = 0n; })).toMatch(/^close position: margin/); });
  it("the wallet says no: said as it is", async () => { const d = { ctx, wallet: { publicKey: owner }, sleep: async () => {}, sender: async () => { throw new Error("User rejected the request."); } }; await expect(closeRcPositionFlow(d as unknown as AddonFlowDeps, { cfgAddress: cfg, told: true })).rejects.toThrow("User rejected the request."); });
});
describe("a press of Close on a live price", () => {
  it.each([0n, LIMIT])("age %s: sent at once, nothing said; a refusal reads as before", async (age) => { w.age = age; expect(await press(false)).toBe("sent"); expect(ops()).toEqual(["1"]); expect(await press(false, [107])).toMatch(/^close position: margin/); });
  it("106 there is still waited for as before", async () => { w.age = 0n; expect(await press(false, [106, 106, 106, 106, 0])).toBe("sent"); expect(tries).toBe(5); });
});
