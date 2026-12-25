// @vitest-environment node
/**
 * Close tries the close first (percolator-launch#4138): on a price that is too old the pool still takes back what it holds on the other side, at the last price, and the market stays
 * open. The real planner and flows on account bytes; the stand-in chain follows Core's rule for an old price (both sides get smaller, or 106), as seen on the live programs.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { MktOff, PflOff, LegOff, MAGIC, PORTFOLIO_SIZE, MARKET_SIZE, companions } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { closeRcPositionFlow, rcTradeFlow, RC_CFG_SIZE, type CloseYes } from "@/lib/engine/addons/views/rc";
import { yesTo, type OldPrice } from "@/lib/engine/addons/views/old-price";

const k = () => Keypair.generate().publicKey, U = 1_000_000n, LIMIT = 200n, LAST = 10_000n, LONG = 1, SHORT = 2, MAXQ = (1n << 64n) - 1n;
const P = { core: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), rc: k(), mint: k() }, cfg = k(), owner = k(), account = k(), RC = companions.riskController, REC = RC.deriveTakerRec(P.rc, cfg, account)[0];
/** where the parser reads the spread */
const SPREAD_AT = [...Array(69).keys()].map((i) => i * 8).find((at) => { const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; b.writeBigUInt64LE(7n, at); try { return RC.parseRiskCfg(b).spreadBps === 7n; } catch { return false; } })!;
/** the holder has `mine` on `side`, the pool `pool` on `poolSide`; `raw`: how many raw units make one effective unit (2 = half of it was auto-deleveraged) */
let w: { side: number; mine: bigint; poolSide: number; pool: bigint; age: bigint; mark: bigint; status: number; raw: bigint; refuse: number | null; dust?: boolean; rec: bigint | null; spread: bigint };
let sent: { op: string; qty?: bigint; limit?: bigint; buys?: boolean; reduceOnly?: boolean }[];
/** runs once the wallet has the transaction, before it lands */
let meanwhile: (() => void) | null;

const portfolio = (o: PublicKey, side: number, raw: bigint) => {
  const b = Buffer.alloc(PORTFOLIO_SIZE); b.writeUInt32LE(MAGIC.PORTFOLIO, 0); P.dex.toBuffer().copy(b, PflOff.dex); o.toBuffer().copy(b, PflOff.owner); b.writeBigUInt64LE(100_000n * U, PflOff.capital);
  if (raw > 0n) { const l = PflOff.headerSize; b[l + LegOff.active] = 1; b[l + LegOff.side] = side; b.writeBigUInt64LE(1n, l + LegOff.marketId); P.market.toBuffer().copy(b, l + LegOff.market); b.writeBigUInt64LE(raw, l + LegOff.rawBasis); }
  return b;
};
const bytesOf = (a: PublicKey) => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1, executable: false, rentEpoch: 0 });
  if (a.equals(cfg)) { const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; [P.core, P.dex, P.market, P.lp].forEach((x, i) => x.toBuffer().copy(b, 8 + 32 * i)); P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504); b.writeBigUInt64LE(w.spread, SPREAD_AT); return of(b, P.rc); }
  if (a.equals(REC)) { const b = Buffer.alloc(RC.REC_SIZE); b.writeUInt32LE(0x54524c50, 0); b[6] = 2; b[5] = w.side === LONG ? 1 : 0; b.writeBigUInt64LE(w.rec ?? w.mine * w.raw, 8); cfg.toBuffer().copy(b, 16); account.toBuffer().copy(b, 48); return w.rec === 0n ? null : of(b, P.rc); }
  if (a.equals(account)) return of(portfolio(owner, w.side, w.dust && w.mine ? 1n : w.mine * w.raw), P.core);
  if (a.equals(P.lp)) return of(portfolio(k(), w.poolSide, w.pool * w.raw), P.core);
  if (a.equals(P.market)) {
    const b = Buffer.alloc(MARKET_SIZE), oi = 20n * U; b.writeUInt32LE(MAGIC.MARKET, 0); b[MktOff.status] = w.status; b.writeBigUInt64LE(1n, MktOff.marketId); P.dex.toBuffer().copy(b, MktOff.dex);
    for (const [at, v] of [[MktOff.markPrice, w.mark], [MktOff.lastOracleSlot, LAST], [MktOff.maxStaleness, LIMIT], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi * w.raw], [MktOff.rawBasisShort, oi * w.raw], [MktOff.adlLong, 1_000_000_000n / w.raw], [MktOff.adlShort, 1_000_000_000n / w.raw]] as const) b.writeBigUInt64LE(v, at);
    return of(b, P.core);
  }
  return null;
};
const refuse = (code: number) => { throw new Error(`custom program error: 0x${code.toString(16)}`); };
const deps = () => ({
  ctx: {
    conn: { getAccountInfo: async (a: PublicKey) => bytesOf(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(bytesOf), getSlot: async () => Number(LAST + w.age) },
    lean: { deployment: { programs: { percolator: P.core }, dex: P.dex, quoteMint: P.mint }, accountHint: () => null, findAccount: async () => ({ address: account }), isTransientError: (c: number | null) => c === 106 || c === 126 || c === 122, explainError: () => "refused",
      client: { getPortfolio: async () => ({ legs: [] }), vaultAccounts: async () => ({ mint: P.mint, vault: k(), tokenProgram: k() }) } },
    dep: { risk: { program: P.rc }, feedRelay: null },
  } as unknown as AddonsContext,
  wallet: { publicKey: owner }, sleep: async () => {},
  sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => {
    meanwhile?.(); meanwhile = null;
    for (const i of a.plan.instructions) {
      if (i.programId.equals(P.core)) { const end = i.data[0] === 14; sent.push({ op: end ? "END" : "clear" }); if (end) { if (w.age <= LIMIT) refuse(105); w.status = 1; } else w.mine = 0n; continue; }
      if (i.data[0] !== 1) continue;
      const buys = i.data[1] === 1, want = i.data.readBigUInt64LE(8), limit = i.data.readBigUInt64LE(16);
      sent.push({ op: "pool", qty: want, limit, buys, reduceOnly: i.data[3] === 1 });
      if (w.refuse !== null) refuse(w.refuse);
      if (buys !== (w.side === SHORT) || !w.mine) refuse(1023);
      const q = want < w.mine ? want : w.mine, opposite = w.pool > 0n && w.poolSide !== w.side;
      const cov = (w.rec ?? w.mine) >= w.mine || q <= w.rec!, px = cov ? w.mark : buys ? w.mark + (w.mark * w.spread) / 10_000n : w.mark - (w.mark * w.spread) / 10_000n;
      if (limit && (buys ? px > limit : px < limit)) refuse(1027);
      if (w.age > LIMIT && (!opposite || q > w.pool)) refuse(106);
      w.mine -= q; if (opposite) w.pool = q > w.pool ? 0n : w.pool - q;
    }
    return "sig";
  },
} as unknown as AddonFlowDeps);
type Asked = Error & { old?: OldPrice; refused?: boolean };
/** one press of Close: null = done, else what it ended in */
const press = (yes: CloseYes = {}): Promise<Asked | null> => closeRcPositionFlow(deps(), { cfgAddress: cfg, ...yes }).then(() => null, (e: Asked) => e);
const ended = () => w.status !== 0 || sent.some((s) => s.op === "END");
beforeEach(() => { sent = []; meanwhile = null; w = { side: LONG, mine: 5n * U, poolSide: SHORT, pool: 8n * U, age: 5_000n, mark: 100n * U, status: 0, raw: 1n, refuse: null, rec: null, spread: 20n }; });

describe.each([["long", LONG, SHORT], ["short", SHORT, LONG]] as const)("close of a %s", (_, side, other) => {
  beforeEach(() => { w.side = side; w.poolSide = other; });
  it.each([0n, LIMIT])("price age %s: one plain close, no question, no price limit", async (age) => {
    w.age = age; expect(await press()).toBeNull(); expect(sent).toEqual([{ op: "pool", qty: MAXQ, limit: 0n, buys: side === SHORT, reduceOnly: true }]); expect(w.mine).toBe(0n);
  });
  it.each([LIMIT + 1n, 5_000n])("price age %s, the pool covers it: says the price and its age first; yes closes at it, the market stays open", async (age) => {
    w.age = age; const q = await press();
    expect(q).toMatchObject({ name: "OldPriceError", old: { mark: 100n * U, ageSlots: age, held: 5n * U, takes: 5n * U } }); expect(sent).toEqual([]);
    expect(await press({ oldPrice: yesTo(q!.old!) })).toBeNull();
    expect(sent).toEqual([{ op: "pool", qty: MAXQ, limit: side === LONG ? 99n * U : 101n * U, buys: side === SHORT, reduceOnly: true }]); expect(w.mine).toBe(0n); expect(ended()).toBe(false);
  });
  it.each([["the same size", 5n * U], ["one unit more", 5n * U + 1n]])("the pool holds %s: all of it goes", async (_n, pool) => {
    w.pool = pool; const q = await press(); expect(await press({ oldPrice: yesTo(q!.old!) })).toBeNull(); expect(w.mine).toBe(0n); expect(ended()).toBe(false);
  });
  it.each([["3 of 5", 3n * U], ["all but one unit", 5n * U - 1n]])("the pool holds %s: that part is offered, and only then is there a question about the market", async (_n, pool) => {
    w.pool = pool; const q = await press(); expect(q).toMatchObject({ name: "OldPriceError", old: { held: 5n * U, takes: pool } });
    expect((await press({ endMarket: true }))!.name).toBe("OldPriceError"); expect(sent).toEqual([]); // a yes to ending does not jump over the part that can go
    expect(await press({ oldPrice: yesTo(q!.old!) })).toBeNull(); expect(sent.map((s) => s.qty)).toEqual([pool]); expect(w.mine).toBe(5n * U - pool); expect(ended()).toBe(false);
    expect((await press())!.name).toBe("EndsMarketError"); expect(ended()).toBe(false);
  });
  it.each([["is on the same side", { poolSide: side }], ["holds nothing", { pool: 0n }]] as const)("the pool %s: nothing is sent before the yes to ending the market", async (_n, now) => {
    Object.assign(w, now); expect(await press()).toMatchObject({ name: "EndsMarketError", refused: false }); expect(sent).toEqual([]);
    expect(await press({ endMarket: true })).toBeNull(); expect(sent[0]).toEqual({ op: "END" }); expect(w.mine).toBe(0n);
  });
});

describe("what changes after the question", () => {
  const yes = async (): Promise<CloseYes> => ({ oldPrice: yesTo((await press())!.old!) });
  it("the pool shrinks before the plan: a new question with the new size, nothing sent", async () => {
    const y = await yes(); w.pool = 2n * U; expect(await press(y)).toMatchObject({ name: "OldPriceError", old: { takes: 2n * U } }); expect(sent).toEqual([]);
  });
  it("the pool is gone before the plan, or between the plan and the landing: the question about the market, never its end", async () => {
    const y = await yes(); w.pool = 0n; expect((await press(y))!.name).toBe("EndsMarketError"); expect(sent).toEqual([]);
    w.pool = 8n * U; meanwhile = () => { w.pool = 0n; }; expect((await press(y))!.name).toBe("EndsMarketError"); expect(ended()).toBe(false); expect(w.mine).toBe(5n * U);
  });
  it.each([106, 107])("the chain refuses it (%s) although the pool covers it: the question about the market, and its yes works", async (code) => {
    const y = await yes(); w.refuse = code; const q = await press(y); expect(q).toMatchObject({ name: "EndsMarketError", refused: true }); expect(ended()).toBe(false);
    expect(await press({ endMarket: true, refused: q!.refused })).toBeNull(); expect(ended()).toBe(true); expect(w.mine).toBe(0n);
  });
  it.each([1023, 122])("a refusal that is about something else (%s) is said as it is, with no question", async (code) => {
    const y = await yes(); w.refuse = code; expect(await press(y)).toMatchObject({ name: "EngineRefusal", code }); expect(ended()).toBe(false);
  });
  it("the pool takes less than the part agreed to: a new question; more than that: the part goes", async () => {
    w.pool = 3n * U; const y = await yes(); w.pool = 2n * U; expect(await press(y)).toMatchObject({ name: "OldPriceError", old: { takes: 2n * U } }); expect(sent).toEqual([]);
    w.pool = 4n * U; expect(await press(y)).toBeNull(); expect(w.mine).toBe(2n * U);
  });
  it("a caller that wants a part closed gets no more than that", async () => {
    const y = await yes(); await closeRcPositionFlow(deps(), { cfgAddress: cfg, qty: 2n * U, ...y }); expect(sent.map((s) => s.qty)).toEqual([2n * U]); expect(w.mine).toBe(3n * U);
  });
  it("a yes to ending the market does not end it when the pool can take the position by then", async () => {
    w.pool = 0n; expect((await press())!.name).toBe("EndsMarketError"); w.pool = 8n * U; expect((await press({ endMarket: true }))!.name).toBe("OldPriceError"); expect(sent).toEqual([]);
  });
  it("there is a new price before the plan: nothing goes at a price nobody agreed to, and Close is plain again", async () => {
    const y = await yes(); w.age = 0n; w.mark = 90n * U; expect((await press(y))!.message).toBe("The price is back. Press Close again."); expect(sent).toEqual([]); expect(await press()).toBeNull();
  });
  it("a worse price lands before the close does: refused by the limit, no question about the market", async () => {
    const y = await yes(); meanwhile = () => { w.age = 0n; w.mark = 98n * U; }; expect(await press(y)).toMatchObject({ name: "EngineRefusal", code: 1027 }); expect(w.mine).toBe(5n * U); expect(ended()).toBe(false);
  });
  it("a price turns old between the plan and the landing of a plain close: a question", async () => {
    w.age = 0n; w.pool = 3n * U; meanwhile = () => { w.age = LIMIT + 1n; }; expect((await press())!.name).toBe("OldPriceError"); expect(ended()).toBe(false);
  });
});

it.each([["long", LONG, SHORT, 975n], ["short", SHORT, LONG, 1025n]] as const)("a %s the pool did not open pays its spread: the limit leaves room for it, also a wide one", async (_n, side, other, worst) => {
  Object.assign(w, { side, poolSide: other, rec: 0n, spread: 150n }); const q = await press(); expect(q!.old!.spreadBps).toBe(150n);
  expect(await press({ oldPrice: yesTo(q!.old!) })).toBeNull(); expect(sent[0]!.limit).toBe((worst * U) / 10n); expect(w.mine).toBe(0n);
});
it("a part that its record covers goes at exactly the last price", async () => { w.pool = 3n * U; w.rec = 3n * U; expect((await press())!.old!.spreadBps).toBe(0n); w.rec = 3n * U - 1n; expect((await press())!.old!.spreadBps).toBe(20n); });
it("counts in what Core trades, also after auto-deleveraging", async () => {
  w.raw = 2n; w.pool = 3n * U; const q = await press(); expect(q!.old).toMatchObject({ held: 5n * U, takes: 3n * U }); expect(await press({ oldPrice: yesTo(q!.old!) })).toBeNull(); expect(w.mine).toBe(2n * U);
});
it("dust that auto-deleveraging left, worth less than one unit, is cleared without a question and without ending the market", async () => {
  w.raw = 2n; w.dust = true; expect(await press()).toBeNull(); expect(sent.map((s) => s.op)).toEqual(["clear"]); expect(ended()).toBe(false);
});

describe("the order ticket goes by the same rule", () => {
  const sell = (qty: bigint) => rcTradeFlow(deps(), { cfgAddress: cfg, buys: false, qty, reduceOnly: true, relayCfg: null }).then(() => null, (e: Error) => e);
  it("a reduction the pool takes goes at the last price with a worst price", async () => { expect(await sell(2n * U)).toBeNull(); expect(sent).toEqual([{ op: "pool", qty: 2n * U, limit: 99n * U, buys: false, reduceOnly: true }]); });
  it("more than that is not sent, and it says how much would go", async () => {
    w.pool = 3n * U; expect((await sell(4n * U))!.message).toBe("There is no fresh price. At the last one the pool can take 3.00 of your 5.00 now."); expect(sent).toEqual([]); expect(await sell(3n * U)).toBeNull();
    expect((await sell(U))!.message).toBe("There is no fresh price, and the pool cannot take this at the last one. Wait for a price.");
  });
  it("on a recent price it carries no limit, as before", async () => { w.age = LIMIT; expect(await sell(2n * U)).toBeNull(); expect(sent[0]!.limit).toBe(0n); });
});
