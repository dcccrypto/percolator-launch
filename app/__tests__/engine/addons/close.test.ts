// @vitest-environment node
/**
 * Close asks the chain (percolator-launch#4138). The real planner, search and flows on account bytes; the stand-in chain runs a transaction the same way for a test run (on a copy) and for
 * a send, with the refusals of the live programs: 106 old price and the pool cannot take it, 107 too little collateral, 1031 the RiskController's exposure rule, 1027 limit, 122 other leg.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, TransactionInstruction, type PublicKey, type VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DEX_SIZE, MAGIC } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { rcTradeFlow, planRcExit, RC_CFG_SIZE, RELAY_CFG_SIZE } from "@/lib/engine/addons/views/rc";
import { closeRcPositionFlow, endMarketFlow, MAX_RUNS, type CloseAnswer, type CloseYes, type EndCheck } from "@/lib/engine/addons/views/close";
import { portfolioBytes, marketBytes, testRun, U, LONG, SHORT } from "../helpers/close-chain";

const k = () => Keypair.generate().publicKey, LIMIT = 200n, LAST = 10_000n, MAXQ = (1n << 64n) - 1n;
const P = { core: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), rc: k(), mint: k(), relayProg: k(), relay: k() }, cfg = k(), owner = k(), account = k(), ata = getAssociatedTokenAddressSync(P.mint, owner);
interface World { side: number; mine: bigint; poolSide: number; pool: bigint; age: bigint; mark: bigint; status: number; raw: bigint; dust?: boolean; spread: bigint; loss: bigint; capital: bigint; wallet: bigint; gate: bigint | null; otherStale: boolean; relayDue: boolean; cranks: bigint }
let w: World, sent: string[][], tested: string[][], down: boolean;
/** the wallet's account is remembered from an earlier read, so a press starts from one batch of reads (readAhead) */
let remembered: boolean;
/** runs once the wallet has the transaction, before it lands */
let meanwhile: (() => void) | null;
class Refused extends Error { constructor(readonly code: number) { super(`custom program error: 0x${code.toString(16)}`); } }
const abs = (x: bigint) => (x < 0n ? -x : x);

const bytesOf = (a: PublicKey) => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1, executable: false, rentEpoch: 0 });
  if (a.equals(cfg)) { const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; [P.core, P.dex, P.market, P.lp].forEach((x, i) => x.toBuffer().copy(b, 8 + 32 * i)); P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504); return of(b, P.rc); }
  if (a.equals(account)) return of(portfolioBytes({ dex: P.dex, owner, market: P.market, side: w.side, raw: w.dust && w.mine ? 1n : w.mine * w.raw, capital: w.capital }), P.core);
  if (a.equals(P.lp)) return of(portfolioBytes({ dex: P.dex, owner: k(), market: P.market, side: w.poolSide, raw: w.pool * w.raw }), P.core);
  if (a.equals(P.market)) return of(marketBytes({ dex: P.dex, mark: w.mark, last: LAST, limit: LIMIT, status: w.status, raw: w.raw }), P.core);
  if (a.equals(P.dex)) { const b = Buffer.alloc(DEX_SIZE); b.writeUInt32LE(MAGIC.DEX, 0); P.mint.toBuffer().copy(b, 8); P.lp.toBuffer().copy(b, 40); return of(b, P.core); }
  if (a.equals(ata) && w.wallet) { const b = Buffer.alloc(165); b.writeBigUInt64LE(w.wallet, 64); return of(b, k()); }
  if (a.equals(P.relay)) { const b = Buffer.alloc(RELAY_CFG_SIZE); b.writeUInt32LE(0x594c5246, 0); b[4] = 3; b[6] = 1; P.market.toBuffer().copy(b, 232); b.writeBigUInt64LE(w.cranks, 320); return of(b, P.relayProg); }
  return null;
};
/** run a transaction on `w` (which it changes): the ops, or the refusal */
function execute(ixs: { programId: PublicKey; data: Uint8Array }[]): { ops: string[]; logs: string[] } {
  const ops: string[] = [], logs: string[] = []; let fresh = false;
  for (const i of ixs) {
    const d = Buffer.from(i.data);
    if (i.programId.equals(P.relayProg)) { ops.push("crank"); if (w.relayDue) { w.cranks += 1n; w.age = 0n; } continue; }
    if (i.programId.equals(P.core)) {
      if (d[0] === 9) { const x = d.readBigUInt64LE(1); if (x > w.wallet) throw new Refused(1); w.wallet -= x; w.capital += x; ops.push(`deposit ${x}`); }
      else if (d[0] === 10) { fresh = true; ops.push("refresh"); }
      else if (d[0] === 14) { ops.push("END"); if (w.age <= LIMIT || w.status) throw new Refused(105); w.status = 1; }
      else { ops.push("clear"); w.mine = 0n; w.capital = w.capital > w.loss ? w.capital - w.loss : 0n; w.loss = 0n; }
      continue;
    }
    if (!i.programId.equals(P.rc) || d[0] !== 1) continue;
    const buys = d[1] === 1, want = d.readBigUInt64LE(8), limit = d.readBigUInt64LE(16), q = want < w.mine ? want : w.mine; ops.push(`${buys ? "buy" : "sell"} ${want === MAXQ ? "all" : want} limit ${limit}${d[3] === 1 ? "" : " NOT reduce-only"}`);
    if (!w.mine || buys !== (w.side === SHORT)) throw new Refused(1023);
    if (w.otherStale && !fresh) throw new Refused(122);
    const px = buys ? w.mark + (w.mark * w.spread) / 10_000n : w.mark - (w.mark * w.spread) / 10_000n, opposite = w.poolSide !== w.side, cost = (abs(w.mark - px) * q) / U;
    if (w.capital < w.loss) throw new Refused(107);
    if (w.capital < w.loss + cost) throw new Refused(108);
    if (limit && (buys ? px > limit : px < limit)) throw new Refused(1027);
    if (w.age > LIMIT && (!opposite || q > w.pool)) throw new Refused(106);
    if (w.gate !== null && q > w.gate) throw new Refused(1031);
    w.capital -= w.loss + cost; w.loss = 0n; w.mine -= q; if (opposite) w.pool = q > w.pool ? 0n : w.pool - q;
    logs.push(`Program log: 0x98, ${[q, px, 0n, buys ? 1n : 0n].map((x) => `0x${x.toString(16)}`).join(", ")}`);
  }
  return { ops, logs };
}
const deps = (feedRelay = false) => ({
  ctx: {
    conn: {
      getAccountInfo: async (a: PublicKey) => bytesOf(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => bytesOf(x) ?? (w.otherStale ? { data: marketBytes({ dex: P.dex }), owner: P.core, lamports: 1, executable: false, rentEpoch: 0 } : null)), getSlot: async () => Number(LAST + w.age), getRecentPrioritizationFees: async () => [],
      getProgramAccounts: async () => [{ pubkey: P.relay, account: bytesOf(P.relay) }],
      simulateTransaction: async (v: VersionedTransaction, o: { accounts: { addresses: string[] } }) => {
        if (down) throw new Error("fetch failed");
        const real = w, keys = v.message.staticAccountKeys; w = { ...w };
        try {
          const { ops, logs } = execute(v.message.compiledInstructions.map((c) => ({ programId: keys[c.programIdIndex]!, data: c.data }))); tested.push(ops);
          return testRun(null, (o.accounts.addresses[0] === P.relay.toBase58() ? bytesOf(P.relay) : bytesOf(account))!.data, logs);
        } catch (e) { if (!(e instanceof Refused)) throw e; tested.push([`refused ${e.code}`]); return testRun(e.code); } finally { w = real; }
      },
    },
    lean: { deployment: { programs: { percolator: P.core }, dex: P.dex, quoteMint: P.mint }, accountHint: () => (remembered ? account : null), findAccount: async () => ({ address: account }), isTransientError: (c: number | null) => c === 106 || c === 126 || c === 122, explainError: () => "refused",
      planDeposit: async (a: { amount: bigint }) => { const data = Buffer.alloc(9); data[0] = 9; data.writeBigUInt64LE(a.amount, 1); return { label: "deposit", signers: [], instructions: [new TransactionInstruction({ programId: P.core, keys: [], data })] }; },
      client: { getPortfolio: async (a: PublicKey) => ({ legs: a.equals(account) && w.otherStale ? [{ market: k(), side: LONG, rawBasis: 5n }] : [] }), vaultAccounts: async () => ({ mint: P.mint, vault: k(), tokenProgram: k() }) } },
    dep: { risk: { program: P.rc }, feedRelay: feedRelay ? P.relayProg : null, relayRoot: k() },
  } as unknown as AddonsContext,
  wallet: { publicKey: owner }, sleep: async () => {},
  sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => {
    meanwhile?.(); meanwhile = null;
    const real = { ...w }; try { const { ops } = execute(a.plan.instructions); sent.push(ops); return "sig"; } catch (e) { w = real; if (e instanceof Refused) sent.push([`refused ${e.code}`]); throw e; }
  },
} as unknown as AddonFlowDeps);
type Asked = CloseAnswer & { code?: number };
/** one press of Close: null = sent, else what it said instead */
const press = (yes?: CloseYes, relay = false): Promise<Asked | null> => closeRcPositionFlow(deps(relay), { cfgAddress: cfg, yes }).then(() => null, (e: Asked) => e);
const end = (sure?: boolean): Promise<EndCheck & Asked & { signature?: string }> => endMarketFlow(deps(), { cfgAddress: cfg, sure }).then((x) => x as never, (e) => e);
/** nothing a press of Close test-ran or sent holds a wind-down, and the market is open */
const open = () => { expect([...sent, ...tested].flat()).not.toContain("END"); expect(w.status).toBe(0); };
beforeEach(() => { sent = []; tested = []; down = false; remembered = false; meanwhile = null; w = { side: LONG, mine: 5n * U, poolSide: SHORT, pool: 8n * U, age: 5_000n, mark: 100n * U, status: 0, raw: 1n, spread: 0n, loss: 0n, capital: 1_000n * U, wallet: 0n, gate: null, otherStale: false, relayDue: false, cranks: 0n }; });

describe.each([["long", LONG, SHORT, "sell", 99n * U], ["short", SHORT, LONG, "buy", 101n * U]] as const)("close of a %s", (_, side, other, way, worst) => {
  beforeEach(() => { w.side = side; w.poolSide = other; });
  it.each([0n, LIMIT])("price age %s: test-run, then sent at once, without a question or a limit", async (age) => {
    w.age = age; expect(await press()).toBeNull(); expect(tested).toEqual([[`${way} all limit 0`]]); expect(sent).toEqual(tested); expect(w.mine).toBe(0n); open();
  });
  it.each([LIMIT + 1n, 5_000n])("price age %s, the chain takes all: price, age and cost first; the yes is test-run with its limit, and sent", async (age) => {
    w.age = age; const q = await press(); expect(q).toMatchObject({ name: "CloseAnswer", price: { mark: 100n * U, ageSlots: age, held: 5n * U }, offers: [{ px: 100n * U, cost: 0n, limitPx: worst }], why: null }); expect(sent).toEqual([]);
    expect(await press(q!.offers[0])).toBeNull(); expect(sent).toEqual([[`${way} all limit ${worst}`]]); expect(tested.at(-1)).toEqual(sent[0]); expect(w.mine).toBe(0n); open();
  });
  it.each([["3 of 5", 3n * U], ["all but one unit", 5n * U - 1n], ["one unit", 1n]])("the pool takes %s: that part is offered and lands, then a press says why the rest does not", async (_n, pool) => {
    w.pool = pool; const q = await press(); expect(q!.offers).toMatchObject([{ qty: pool }]); expect(await press(q!.offers[0])).toBeNull(); expect(w.mine).toBe(5n * U - pool);
    expect(await press()).toMatchObject({ offers: [], why: { code: 106, money: false } }); open();
  });
  it.each([["is on the same side", { poolSide: side }], ["holds nothing", { pool: 0n }]] as const)("the pool %s: says so, nothing is sent and nothing ends", async (_n, now) => {
    Object.assign(w, now); expect(await press()).toMatchObject({ offers: [], why: { code: 106 } }); expect(sent).toEqual([]); open();
  });
});

describe("what the app does not know, the chain says", () => {
  it.each([5_000n, 0n])("the RiskController refuses the whole size (1031) and takes 2 of 5, price age %s: 2 are offered (council round 6, F2)", async (age) => {
    w.age = age; w.gate = 2n * U; const q = await press(); expect(q!.offers).toMatchObject([{ qty: 2n * U }]); expect(await press(q!.offers[0])).toBeNull(); expect(w.mine).toBe(3n * U); open();
  });
  it.each([1_234_567n, 77n])("an odd limit (%s): the largest size to about 1 %, in a bounded number of test runs", async (gate) => {
    w.gate = gate; const got = (await press())!.offers[0]!.qty!; expect(got).toBeLessThanOrEqual(gate); expect(got * 100n).toBeGreaterThanOrEqual(gate * 98n); expect(tested.length).toBeLessThanOrEqual(MAX_RUNS);
  });
  it("the loss is larger than the collateral (107): the least deposit that makes it go, in the same transaction (round 6, F1)", async () => {
    Object.assign(w, { capital: 60n * U, loss: 62n * U + 123n, wallet: 500n * U }); const q = await press(); expect(q!.offers).toMatchObject([{ deposit: 2_010_000n, px: 100n * U }]); expect(sent).toEqual([]);
    expect(await press(q!.offers[0])).toBeNull(); expect(sent).toEqual([["deposit 2010000", `sell all limit ${99n * U}`]]); expect(w.mine).toBe(0n); open();
  });
  it("the money is not there: says so; the pool being too small as well is what is named with the money behind it", async () => {
    Object.assign(w, { capital: 60n * U, loss: 62n * U, wallet: U }); expect(await press()).toMatchObject({ offers: [], why: { code: 107, money: true, wallet: U } });
    Object.assign(w, { wallet: 50n * U, pool: 0n }); expect(await press()).toMatchObject({ offers: [], why: { code: 106, money: true } }); open();
  });
  it("both a part without money and all of it with a deposit", async () => {
    Object.assign(w, { spread: 100n, capital: 3n * U, wallet: 50n * U }); const q = await press(); expect(q!.offers).toMatchObject([{ deposit: 2n * U, cost: 5n * U }, { qty: 3n * U, cost: 3n * U }]); open();
  });
  it("only a part, and only with a deposit", async () => {
    Object.assign(w, { capital: 60n * U, loss: 62n * U, wallet: 500n * U, pool: 3n * U }); const q = await press(); expect(q!.offers).toMatchObject([{ deposit: 2n * U, qty: 3n * U }]); expect(await press(q!.offers[0])).toBeNull(); expect(w.mine).toBe(2n * U); open();
  });
  it("another market of the holder needs its refresh (122): it goes in, and is sent like that", async () => {
    w.otherStale = true; const q = await press(); expect(q!.offers).toHaveLength(1); expect(await press(q!.offers[0])).toBeNull(); expect(sent).toEqual([["refresh", `sell all limit ${99n * U}`]]);
  });
  it("the pool's spread: shown as what it costs, and the worst price leaves room for it", async () => {
    w.spread = 150n; const q = await press(); expect(q!.offers).toMatchObject([{ px: 98_500_000n, cost: 7_500_000n, limitPx: 97_515_000n }]); expect(await press(q!.offers[0])).toBeNull();
  });
  it("dust that auto-deleveraging left is cleared without a question", async () => { w.raw = 2n; w.dust = true; expect(await press()).toBeNull(); expect(sent).toEqual([["clear"]]); open(); });
  it("the network does not answer: says so and lets them send the plain close, with a worst price; that is the only send without a test run", async () => {
    down = true; const q = await press(); expect(q!.offers).toEqual([{ untested: true, px: null, cost: 0n, limitPx: 99n * U }]); expect(sent).toEqual([]);
    expect(await press(q!.offers[0])).toBeNull(); expect(sent).toEqual([[`sell all limit ${99n * U}`]]);
    w.mine = 5n * U; w.age = 0n; expect((await press())!.offers).toMatchObject([{ untested: true }]); open();
  });
  it("the plain close is refused by the chain: the wallet is asked once, and the next try is test-run again", async () => {
    down = true; const q = await press(); meanwhile = () => { down = false; w.pool = 3n * U; }; expect(await press(q!.offers[0])).toMatchObject({ offers: [{ qty: 3n * U }] }); expect(sent).toEqual([["refused 106"]]); open();
  });
  it("no position any more: says so", async () => { const q = await press(); w.mine = 0n; expect((await press(q!.offers[0]))!.message).toBe("no position to close on this market"); });
});

describe("what changes after the answer", () => {
  it("the pool shrinks before the yes: a new answer with the new size, nothing sent", async () => { const q = await press(); w.pool = 2n * U; expect(await press(q!.offers[0])).toMatchObject({ offers: [{ qty: 2n * U }] }); expect(sent).toEqual([]); open(); });
  it("the pool shrinks between the test run and the landing: refused, read again (not from the press's batch), and a new answer (round 6, F6)", async () => {
    const q = await press(); meanwhile = () => { w.pool = 2n * U; }; expect(await press(q!.offers[0])).toMatchObject({ offers: [{ qty: 2n * U }] }); expect(sent).toEqual([["refused 106"]]);
    meanwhile = () => { w.pool = 0n; }; expect(await press({ qty: 2n * U })).toMatchObject({ offers: [], why: { code: 106 } }); expect(w.mine).toBe(5n * U); open();
  });
  it("on a live price: the holder's size changes under the press; the close is planned again from a fresh read", async () => {
    w.age = 0n; w.mine = 5n * U; meanwhile = () => { w.age = 5_000n; w.pool = 3n * U; }; const q = await press(); expect(sent).toEqual([["refused 106"]]); expect(q).toMatchObject({ price: { ageSlots: 5_000n }, offers: [{ qty: 3n * U }] }); open();
  });
  it("a price more than 1 % worse comes in first: refused by the limit (1027), then a new answer at the new price", async () => {
    w.pool = 3n * U; const q = await press(); meanwhile = () => { w.mark = 98n * U; }; expect(await press(q!.offers[0])).toMatchObject({ price: { mark: 98n * U }, offers: [{ qty: 3n * U, limitPx: 97_020_000n }] }); expect(sent).toEqual([["refused 1027"]]); open();
  });
  it("a retry does not plan from the press's own batch (round 6, F6): the price got too old and the pool was short for a moment, so the second plan asks at the old price instead of sending", async () => {
    remembered = true; w.age = 0n; const d = deps(); meanwhile = () => { w.age = 5_000n; w.pool = 0n; }; (d as { sleep: unknown }).sleep = async () => { w.pool = 8n * U; };
    const q = await closeRcPositionFlow(d, { cfgAddress: cfg }).then(() => null, (e: Asked) => e); expect(sent).toEqual([["refused 106"]]); expect(q).toMatchObject({ price: { ageSlots: 5_000n }, offers: [{ px: 100n * U, limitPx: 99n * U }] }); open();
  });
  it("a new answer after a yes is not made from the press's own batch either: the price it names is the one of now", async () => {
    remembered = true; const q = await press(); meanwhile = () => { w.mark = 98n * U; }; expect(await press(q!.offers[0])).toMatchObject({ price: { mark: 98n * U }, offers: [{ px: 98n * U, limitPx: 97_020_000n }] }); expect(sent).toEqual([["refused 1027"]]); open();
  });
  it("a refusal that does not go away is said by its name, after a bounded number of tries", async () => {
    w.age = 0n; const d = deps(); let n = 0; (d as { sender: unknown }).sender = async () => { n++; throw new Error("custom program error: 0x6a"); };
    await expect(closeRcPositionFlow(d, { cfgAddress: cfg })).rejects.toMatchObject({ name: "EngineRefusal", code: 106 }); expect(n).toBe(4);
  });
  it("the wallet says no: nothing is tried again", async () => { w.age = 0n; const d = deps(); let n = 0; (d as { sender: unknown }).sender = async () => { n++; throw new Error("User rejected the request."); }; await expect(closeRcPositionFlow(d, { cfgAddress: cfg })).rejects.toThrow(/rejected/); expect(n).toBe(1); });
});

describe("bringing a price in", () => {
  it("only when a test run says the relay takes one: then the close goes at the new price", async () => { w.pool = 0n; w.relayDue = true; expect(await press(undefined, true)).toBeNull(); expect(sent).toEqual([["crank"], ["sell all limit 0"]]); });
  it("a relay that would hold it: the wallet is not asked", async () => { w.pool = 0n; expect(await press(undefined, true)).toMatchObject({ offers: [], why: { code: 106 } }); expect(sent).toEqual([]); });
});

describe("the order ticket", () => {
  const sell = (qty: bigint) => rcTradeFlow(deps(), { cfgAddress: cfg, buys: false, qty, reduceOnly: true, relayCfg: null }).then(() => null, (e: Asked) => e);
  it("a reduction on an old price: price and age first, then that size goes (round 6, F3)", async () => { const q = await sell(2n * U); expect(q).toMatchObject({ price: { ageSlots: 5_000n }, offers: [{ qty: 2n * U }] }); expect(sent).toEqual([]); expect(await press(q!.offers[0])).toBeNull(); expect(w.mine).toBe(3n * U); open(); });
  it("the pool shrinks before the yes: the new answer is about the size of the order, not about the whole position", async () => { const q = await sell(2n * U); w.pool = U; expect((await press(q!.offers[0]))!.offers).toMatchObject([{ qty: U, asked: 2n * U }]); w.pool = 8n * U; meanwhile = () => { w.pool = 3n * U; w.gate = U; }; expect((await press(q!.offers[0]))!.offers).toMatchObject([{ qty: U }]); });
  it("more than the chain takes: the part that goes is offered", async () => { w.pool = 3n * U; expect((await sell(4n * U))!.offers).toMatchObject([{ qty: 3n * U }]); });
  it("on a live price as before: one reduce-only order", async () => { w.age = LIMIT; expect(await sell(2n * U)).toBeNull(); expect(sent).toEqual([["sell 2000000 limit 0"]]); expect(tested).toEqual([]); });
});

describe("the emergency page is the only way to end a market", () => {
  const stuck = () => { w.pool = 0n; };
  it("nothing goes: the first press says what is left, and sends nothing; the second one ends it and leaves that", async () => {
    stuck(); w.loss = 40n * U; expect(await end()).toEqual({ mark: 100n * U, capital: 960n * U, pending: 0n, money: false }); expect(sent).toEqual([]); expect(w.status).toBe(0);
    expect((await end(true)).signature).toBe("sig"); expect(sent).toEqual([["END", "clear"]]); expect(w.status).toBe(1); expect(w.capital).toBe(960n * U);
  });
  it("a close goes, all or a part, or with a deposit: both presses offer it, and the market stays open", async () => {
    for (const now of [{}, { pool: 3n * U }, { gate: 1n }, { capital: 60n * U, loss: 62n * U, wallet: 500n * U }]) for (const sure of [false, true]) { Object.assign(w, { pool: 8n * U, gate: null, capital: 1_000n * U, loss: 0n, wallet: 0n }, now); expect((await end(sure)).offers).toHaveLength(1); }
    expect(sent).toEqual([]); open();
  });
  it("collateral is added, or money comes into the wallet, after the check: the second press does not end it (round 6, F1)", async () => {
    Object.assign(w, { capital: 60n * U, loss: 62n * U }); expect(await end()).toMatchObject({ capital: 0n, money: true });
    w.wallet = 10n * U; expect((await end(true)).offers).toMatchObject([{ deposit: 2n * U }]); w.wallet = 0n; w.capital = 70n * U; expect((await end(true)).offers).toMatchObject([{ px: 100n * U }]); expect(sent).toEqual([]); expect(w.status).toBe(0);
  });
  it("not without an answer from the network, and not on a live price", async () => {
    stuck(); down = true; expect((await end(true)).message).toMatch(/did not answer.*not ended/); down = false; w.age = 0n; expect((await end(true)).message).toMatch(/live price or has ended/); expect(sent).toEqual([]); expect(w.status).toBe(0);
  });
  it("the planner hands a wind-down out only when asked for one", async () => {
    stuck(); const ends = async (end?: boolean) => (await planRcExit(deps().ctx, { owner, account, cfgAddress: cfg, end })).instructions.some((i) => i.programId.equals(P.core) && i.data[0] === 14);
    expect(await ends()).toBe(false); expect(await ends(true)).toBe(true);
  });
});
