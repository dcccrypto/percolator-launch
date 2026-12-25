// @vitest-environment node
/** On an old price the pool still takes back what it sold, at the last price, and the market stays open. The real exit planner on account bytes: the question whether to end a market comes only for what cannot go that way. */
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, type TransactionInstruction } from "@solana/web3.js";
import { MktOff, companions } from "@percolator/lean";
import { rcCfgBytes, portfolioBytes, marketBytes } from "./rc-bytes";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { EngineRefusal } from "@/lib/engine/send";
import { closeRcPositionFlow, EndsMarketError } from "@/lib/engine/addons/views/rc";
import { EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";

const k = () => Keypair.generate().publicKey, U = 1_000_000n, RC = companions.riskController;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k() }, cfg = k(), owner = k(), account = k(), rec = RC.deriveTakerRec(P.rcProg, cfg, account)[0];
const LONG = 1, SHORT = 2, TRADE = 1, LIMIT = 200n, LAST = 1_000n;

/** the holder is long `mine`, `covered` of it bought from the pool; the pool holds `pool` on `poolSide` */
let w: { mine: bigint; covered: bigint; pool: bigint; poolSide: number; age: bigint }, sent: { program: string; op: number }[][], refuse: number | null;
const u64 = (b: Buffer, at: number, v: bigint) => { b.writeBigUInt64LE(v, at); };
const leg = (side: number, rawBasis: bigint) => (rawBasis ? [{ market: P.market, marketId: 1n, side, rawBasis }] : []);
const bytesOf = (a: PublicKey): { data: Buffer; owner: PublicKey; lamports: number } | null => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1_000_000 });
  if (a.equals(cfg)) return of(rcCfgBytes({ ...P, lpPortfolio: P.lp }), P.rcProg);
  if (a.equals(account)) return of(portfolioBytes({ dex: P.dex, owner, capital: 1_000n * U, places: leg(LONG, w.mine) }), P.percolator);
  if (a.equals(P.lp)) return of(portfolioBytes({ dex: P.dex, owner: k(), capital: 100_000n * U, places: leg(w.poolSide, w.pool) }), P.percolator);
  if (a.equals(P.market)) {
    const m = marketBytes({ marketId: 1n, dex: P.dex }), oi = 20n * U;
    for (const [o, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, LAST], [MktOff.maxStaleness, LIMIT], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi], [MktOff.rawBasisShort, oi]] as const) u64(m, o, v);
    return of(m, P.percolator);
  }
  if (a.equals(rec) && w.covered) { const b = Buffer.alloc(RC.REC_SIZE); b.writeUInt32LE(0x54524c50, 0); b[5] = 1; u64(b, 8, w.covered); cfg.toBuffer().copy(b, 16); account.toBuffer().copy(b, 48); return of(b, P.rcProg); }
  if (a.equals(SYSVAR_CLOCK_PUBKEY)) { const b = Buffer.alloc(40); u64(b, 0, LAST + w.age); return of(b, k()); }
  return null;
};
/** each sent order takes from the holder, its record and the pool what the program would */
const deps = () => ({
  ctx: {
    conn: { getAccountInfo: async (a: PublicKey) => bytesOf(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(bytesOf), getProgramAccounts: async () => [], getSlot: async () => Number(LAST + w.age) },
    lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, accountHint: () => null, findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" },
    dep: { risk: { program: P.rcProg } },
  } as unknown as AddonsContext,
  wallet: { publicKey: owner }, sleep: async () => {},
  sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => {
    if (refuse !== null) throw new EngineRefusal(refuse, `refused ${refuse}`, "close");
    sent.push(a.plan.instructions.map((i) => ({ program: i.programId.equals(P.rcProg) ? "pool" : "core", op: i.data[0]! })));
    if (sent.at(-1)!.some((i) => i.program === "pool" && i.op === TRADE)) { const q = [w.mine, w.covered, w.pool].reduce((x, y) => (x < y ? x : y)); w = { ...w, mine: w.mine - q, covered: w.covered - q, pool: w.pool - q }; } else w.mine = 0n;
    return `sig${sent.length}`;
  },
} as unknown as AddonFlowDeps);
const close = (endMarket?: boolean) => closeRcPositionFlow(deps(), { cfgAddress: cfg, endMarket });
beforeEach(() => { refuse = null; sent = []; w = { mine: 5n * U, covered: 5n * U, pool: 6n * U, poolSide: SHORT, age: 5_000n }; });

describe("closing on a price that is too old", () => {
  it("what was bought from the pool goes back to it, and nobody is asked to end the market", async () => {
    await close();
    expect(sent).toEqual([[{ program: "pool", op: TRADE }]]); expect(w.mine).toBe(0n);
    expect(EXIT_WINDOW_TEXT).not.toMatch(/all of this needs a (fresh|recent) price/i); // the page must not deny what just went
  });
  it("the pool can take a part: that part goes, and the question is about the rest", async () => {
    w.pool = 3n * U;
    await expect(close()).rejects.toMatchObject({ name: "EndsMarketError", partClosed: true });
    expect(sent).toEqual([[{ program: "pool", op: TRADE }]]); expect(w.mine).toBe(2n * U);
  });
  for (const [name, now] of [["the pool is on the same side", { poolSide: LONG }], ["the pool holds nothing", { pool: 0n }], ["none of it was bought from the pool", { covered: 0n }]] as const) it(`${name}: nothing is sent before the answer`, async () => {
    w = { ...w, ...now };
    await expect(close()).rejects.toBeInstanceOf(EndsMarketError); expect(sent).toEqual([]);
    await close(true);
    expect(sent).toHaveLength(1); expect(sent[0]!.every((i) => i.program === "core" || i.op !== TRADE)).toBe(true);
  });
  it("a yes to ending the market is not used once the pool can take the position", async () => {
    w.pool = 0n; await expect(close()).rejects.toBeInstanceOf(EndsMarketError);
    w.pool = 6n * U; await close(true);
    expect(sent).toEqual([[{ program: "pool", op: TRADE }]]);
  });
  it("a loss above the collateral is told as that, and never as a reason to end the market", async () => {
    refuse = 107;
    const e = await close().catch((x) => x as Error);
    expect(e).not.toBeInstanceOf(EndsMarketError); expect(String((e as Error).message)).toMatch(/add collateral/);
    await expect(close(true)).rejects.toThrow(/add collateral/); expect(sent).toEqual([]); // the old answer does not end it either
    refuse = null; await close(true); // collateral was added
    expect(sent).toEqual([[{ program: "pool", op: TRADE }]]);
  });
});
