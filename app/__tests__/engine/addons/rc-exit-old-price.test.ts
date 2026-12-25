// @vitest-environment node
/** No press in this app ends a market. On an old price the pool still takes back what it sold, at the last price; what cannot go that way waits for a price. The real exit planner on account bytes. */
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { MktOff, PflOff, LegOff, companions } from "@percolator/lean";
import { rcCfgBytes, portfolioBytes, marketBytes } from "./rc-bytes";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { EngineRefusal, sendPlan, noteCore } from "@/lib/engine/send";
import { closeRcPositionFlow, planRcExit, rcTradeFlow, NoPriceError, CLEAR_WAITS_LINE } from "@/lib/engine/addons/views/rc";
import { EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";

const k = () => Keypair.generate().publicKey, U = 1_000_000n, RC = companions.riskController;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k() }, cfg = k(), owner = k(), account = k(), rec = RC.deriveTakerRec(P.rcProg, cfg, account)[0];
const LONG = 1, SHORT = 2, TRADE = 1, LIMIT = 200n, LAST = 1_000n;

/** the holder is long `mine`, `covered` of it bought from the pool; the pool holds `pool` on `poolSide` */
let w: { mine: bigint; covered: bigint; pool: bigint; poolSide: number; age: bigint; /** the holder's leg after auto-deleveraging: nothing to trade, `loss` USDC atoms unpaid beyond the collateral */ dead?: { loss: bigint; buffer: bigint; status?: number } }, sent: { program: string; op: number }[][], refuse: number | null;
const u64 = (b: Buffer, at: number, v: bigint) => { b.writeBigUInt64LE(v, at); };
const leg = (side: number, rawBasis: bigint) => (rawBasis ? [{ market: P.market, marketId: 1n, side, rawBasis }] : []);
const bytesOf = (a: PublicKey): { data: Buffer; owner: PublicKey; lamports: number } | null => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1_000_000 });
  if (a.equals(cfg)) return of(rcCfgBytes({ ...P, lpPortfolio: P.lp }), P.rcProg);
  if (a.equals(account)) { const b = portfolioBytes({ dex: P.dex, owner, capital: 1_000n * U, places: leg(LONG, w.mine) }); if (w.dead) u64(b, PflOff.headerSize + LegOff.entryK, entryK(w.dead.loss)); return of(b, P.percolator); }
  if (a.equals(P.lp)) return of(portfolioBytes({ dex: P.dex, owner: k(), capital: 100_000n * U, places: leg(w.poolSide, w.pool) }), P.percolator);
  if (a.equals(P.market)) {
    const m = marketBytes({ marketId: 1n, dex: P.dex }), oi = 20n * U;
    for (const [o, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, LAST], [MktOff.maxStaleness, LIMIT], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi], [MktOff.rawBasisShort, oi]] as const) u64(m, o, v);
    if (w.dead) { u64(m, MktOff.oiLong, 0n); u64(m, MktOff.oiShort, 0n); u64(m, MktOff.buffer, w.dead.buffer); m[MktOff.status] = w.dead.status ?? 0; }
    return of(m, P.percolator);
  }
  if (a.equals(rec) && w.covered) { const b = Buffer.alloc(RC.REC_SIZE); b.writeUInt32LE(0x54524c50, 0); b[5] = 1; u64(b, 8, w.covered); cfg.toBuffer().copy(b, 16); account.toBuffer().copy(b, 48); return of(b, P.rcProg); }
  if (a.equals(SYSVAR_CLOCK_PUBKEY)) { const b = Buffer.alloc(40); u64(b, 0, LAST + w.age); return of(b, k()); }
  return null;
};
/** the entry index that makes the leg owe its 1,000 USDC of collateral and `loss` more, at an index of 0 now */
const entryK = (loss: bigint) => ((1_000n * U + loss) * 1_000_000n * 10_000n) / w.mine;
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
const flow = (x: object = {}) => closeRcPositionFlow(deps(), { cfgAddress: cfg, told: true, ...x });
const said = (p: Promise<unknown>) => p.then(() => "sent", (e: Error) => e.message);
const order = [[{ program: "pool", op: TRADE }]];
beforeEach(() => { refuse = null; sent = []; w = { mine: 5n * U, covered: 5n * U, pool: 6n * U, poolSide: SHORT, age: 5_000n }; });

describe("closing on a price that is too old", () => {
  it("what was bought from the pool goes back to it", async () => {
    await flow(); expect(sent).toEqual(order); expect(w.mine).toBe(0n);
    expect(EXIT_WINDOW_TEXT).not.toMatch(/all of this needs a (fresh|recent) price|wind-down/i);
  });
  it("the pool can take a part: that part goes, the rest waits for a price", async () => {
    w.pool = 3n * U;
    expect(await said(flow())).toBe("Part of your position is closed. The rest cannot be closed now: the market's price is 33 min old, and the pool does not take it at that price. Try again when a new price arrives.");
    expect(sent).toEqual(order); expect(w.mine).toBe(2n * U);
  });
  for (const [name, now] of [["the pool is on the same side", { poolSide: LONG }], ["the pool holds nothing", { pool: 0n }], ["none of it was bought from the pool", { covered: 0n }]] as const) it(`${name}: nothing is sent, however often it is pressed`, async () => {
    w = { ...w, ...now };
    for (let i = 0; i < 3; i++) expect(await said(flow({ told: false }))).toBe("Your position cannot be closed now: the market's price is 33 min old, and the pool does not take it at that price. Nothing was sent and your position is unchanged. Try again when a new price arrives.");
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg })).rejects.toBeInstanceOf(NoPriceError);
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg, qty: U })).rejects.toBeInstanceOf(NoPriceError); // the client's own words for a part offer to end the market
    expect(sent).toEqual([]);
    w = { ...w, covered: 5n * U, pool: 6n * U, poolSide: SHORT }; await flow(); expect(sent).toEqual(order);
  });
  it("a page that did not know yet: the first press says price and age and sends nothing, the second one sends", async () => {
    const once = () => said(flow({ told: false, per: 1_000n }));
    expect(await once()).toBe("The last price, $0.1, is 33 min old. A close is based on it, unless a newer one lands first. Nothing was sent. Press again to send it."); expect(sent).toEqual([]);
    expect(await once()).toBe("sent");
    expect(sent).toEqual(order);
  });
  it.each([[107, /not enough margin.*add collateral \(107\)\. The market's price is 33 min old/], [1031, /: refused, the market's price is 33 min old/], [106, /: refused, the market's price is 33 min old/]] as const)("the chain refuses it (%s): why, how old the price is, and that nothing changed", async (code, why) => {
    refuse = code; const e = await said(flow());
    expect(e).toMatch(why); expect(e).toMatch(/Try a smaller size, or again when a new price arrives\. Your position is unchanged\.$/); expect(sent).toEqual([]);
  });
  it.each([106, 107])("the order ticket says the same (%s)", async (code) => {
    refuse = code; const read = async () => ({ input: { cfg: { market: P.market }, taker: { signed: 5n * U } } });
    const e = await said(rcTradeFlow(deps(), { cfgAddress: cfg, buys: false, qty: U, reduceOnly: true, told: true, relayCfg: null }, { read: read as never }));
    expect(e).toMatch(/33 min old/); expect(e).toMatch(/Your position is unchanged\.$/);
  });
  it("on a fresh price nothing is said and a refusal reads as before", async () => {
    w.age = LIMIT; await flow({ told: false }); expect(sent).toEqual(order);
    w = { ...w, mine: 5n * U, covered: 5n * U, pool: 6n * U }; refuse = 107; expect(await said(flow({ told: false }))).not.toMatch(/old/);
  });
});

/** Core charges a dead leg's unpaid loss to the market's buffer, and an empty buffer ends the market: found by the council on percolator-launch#4145 */
describe("a position that auto-deleveraging left with nothing to trade", () => {
  const LOSS = 12n * U;
  it.each([0n, 5_000n])("price age %s: the clear is sent only when the buffer keeps something", async (age) => {
    for (const [buffer, goes] of [[0n, false], [2n * U, false], [LOSS, false], [LOSS + 1n, false], [LOSS + U, true], [200n * U, true]] as const) {
      sent = []; w = { mine: 5n * U, covered: 0n, pool: 0n, poolSide: SHORT, age, dead: { loss: LOSS, buffer } };
      expect(await said(flow())).toBe(goes ? "sent" : CLEAR_WAITS_LINE);
      expect(sent.map((t) => t.at(-1)!.op)).toEqual(goes ? [13] : []);
    }
  });
  it("one that owes nothing, or in a market that has ended already, is cleared whatever the buffer holds", async () => {
    w = { ...w, covered: 0n, dead: { loss: -U, buffer: 0n } }; expect(await said(flow())).toBe("sent");
    w = { mine: 5n * U, covered: 0n, pool: 0n, poolSide: SHORT, age: 0n, dead: { loss: LOSS, buffer: 0n, status: 1 } }; expect(await said(flow())).toBe("sent");
    expect(sent.map((t) => t.at(-1)!.op)).toEqual([13, 13]);
  });
});

describe("the send step", () => {
  const core = k(), ix = (programId: PublicKey, ...data: number[]) => new TransactionInstruction({ programId, keys: [], data: Buffer.from(data) });
  const send = (...instructions: TransactionInstruction[]) => said(sendPlan({ connection: {} as never, wallet: { publicKey: null } as never, plan: { label: "x", signers: [], instructions } }));
  it("signs no transaction with Core's op 14 in it, whatever follows the first byte", async () => {
    expect(await send(ix(k(), 14))).toMatch(/end the market for everyone/); // before Core's address is known every op 14 counts
    noteCore(core);
    for (const l of [[ix(core, 14)], [ix(core, 14, 0)], [ix(core, 10), ix(core, 14, 9, 9), ix(core, 13)]]) expect(await send(...l)).toBe("This would end the market for everyone. The app does not do that. Nothing was sent.");
    for (const l of [[ix(k(), 14, 1)], [ix(core, 13)], [ix(core, 1, 14)]]) expect(await send(...l)).not.toMatch(/end the market/);
  });
});
