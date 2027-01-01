// @vitest-environment happy-dom
/** A market with a closing date (views/lock.ts, views/closing.ts): what its traders read from the day of the notice on, who the creator sees, and the close that anybody may send after the date. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";

const k = () => Keypair.generate().publicKey, U = 1_000_000n, NOW = 1_800_000_000n;
const P = k(), DEX = k(), MKT = k(), RC_PROG = k(), CFG = k(), LPP = k(), me = k(), RELAY = k(), FEED = k();
const s = vi.hoisted(() => ({ crowd: null as unknown, open: 0n, sims: [] as unknown[], proof: true, fees: 0n, part: 0n, all: 0n, buffer: 50n, pay: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), planPayoutFirst: () => s.pay!(), waitingIn: async () => ({ toBuffer: s.part, fees: s.all }) }));
vi.mock("@/lib/engine/addons/held", async (o) => ({ ...(await o<object>()), readCrowd: async () => s.crowd }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()),
  parseOwnedRiskCfg: () => ({ percolator: P, dex: DEX, market: MKT, lpAuth: me, lpPortfolio: LPP, marketId: 1n }),
  feedProofOf: async () => (s.proof ? { relayCfg: RELAY, feed: FEED, crank: [new TransactionInstruction({ programId: RELAY, keys: [], data: Buffer.from([1]) })] } : undefined) }));
vi.mock("@percolator/lean", async (o) => { const m = await o<typeof import("@percolator/lean")>(); return { ...m, parseMarket: (b: Buffer) => ({ buffer: b.readBigUInt64LE(0), status: b[8] }), parsePortfolio: (b: Buffer) => ({ legs: b[8] ? [{ market: MKT, rawBasis: 1n }] : [], capital: b.readBigUInt64LE(0) }), companions: { ...m.companions,
  riskController: { ...m.companions.riskController, assertCfgBound: () => {}, parseRiskCfg: (b: Buffer) => ({ rcLong: b.readBigUInt64LE(0), rcShort: 0n }) },
  riskExit: { ...m.companions.riskExit, worthOf: vi.fn((_: unknown, l: { rawBasis: bigint }) => l.rawBasis) },
  poolOrders: { ...m.companions.poolOrders, seatFields: (_: unknown, i: { data: Uint8Array }) => ({ wallet: new PublicKey(i.data.slice(0, 32)), portfolio: new PublicKey(i.data.slice(32, 64)), rcfg: CFG }) } } }; });
import { NO_SOL_FOR_FEES_MESSAGE } from "@/lib/errorMessages";
import { ENDED_ALREADY, HOLDERS_UNREAD, NOBODY_LEFT, NONE_TAKEN, ONLY_DUST, NOT_ALL_TRIED, NOT_CLOSED_YET, THE_REST, planCloseHolders, readHolders, opensLine, sendCloseHolders, stoppedLine } from "@/lib/engine/addons/views/closing";
import { clockKept, closingLine, closingOf, lockDate, lockDay, lockedVaultLine } from "@/lib/engine/addons/views/lock";
import { isOver } from "@/lib/engine/addons/views/market-order";
import { isOverAt, visibleItems } from "@/lib/engine/addons/views/read";
import { LOCK_RULE, WHO_CLOSES } from "@/lib/engine/addons/views/start-money";
import { RISK_SECTIONS } from "@/components/lean/app/pages/LeanEarnRiskText";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { ownerNotices } from "@/lib/engine/addons/views/owner-notices";
import { lockLine, lpWays } from "@/lib/engine/addons/views/lp-withdraw";
import { underText } from "@/lib/engine/addons/seat/words";
import { stageLine } from "@/lib/engine/addons/views/enable";
import { CLOSES_YOURS, ClosingNotice, Holders } from "@/components/lean/addons/ClosingParts";

const worth = companions.riskExit.worthOf;
const cfgBytes = (open: bigint, end: bigint | null = NOW) => { const b = Buffer.alloc(472); b.writeBigUInt64LE(open, 0); b[6] = 0x81; b.writeBigUInt64LE(end ?? 0xffffffffffffffffn, 200); b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); return b; };
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ wallet: k(), seat: k(), address: k(), raw: BigInt(n - i) * U, side: undefined as "short" | undefined }));
const crowdOf = (l: ReturnType<typeof people>, whole = true) => ({ whole, market: { marketId: 1n, markPrice: 2n * U, rewardAccrued: s.fees, buffer: s.buffer, status: 0 }, books: [
  { address: LPP, book: { owner: RC_PROG, legs: [{ market: MKT, marketId: 1n, rawBasis: 5n * U, sideName: "short" }] } },
  ...l.map((x) => ({ address: x.address, book: { owner: x.seat, legs: [{ market: MKT, marketId: 1n, rawBasis: x.raw, sideName: x.side ?? "long" }] } })) ] });
const world = { end: NOW as bigint | null, now: NOW as bigint | null, list: people(0), sim: [] as (bigint | "refused" | "AccountNotFound")[] };
const conn = {
  getAccountInfo: async (key: PublicKey) => { if (!key.equals(SYSVAR_CLOCK_PUBKEY)) return { data: cfgBytes(s.open, world.end), owner: RC_PROG }; if (world.now === null) return null; const b = Buffer.alloc(40); b.writeBigInt64LE(world.now, 32); return { data: b, owner: P }; },
  getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((key) => { const x = world.list.find((y) => y.seat.equals(key)); return x ? { data: Buffer.concat([x.wallet.toBuffer(), x.address.toBuffer()]), owner: RC_PROG } : null; }),
  simulateTransaction: async (tx: unknown) => { s.sims.push(tx); const r = world.sim.shift() ?? "refused"; return { value: typeof r === "string" ? { err: r } : { err: null, accounts: [{ data: [cfgBytes(r).toString("base64"), "base64"] }] } }; },
};
const ctx = { conn, lean: { deployment: { programs: { percolator: P }, dex: DEX } }, dep: { risk: { program: RC_PROG } } } as unknown as AddonsContext;
const plan = () => planCloseHolders(ctx, { cfgAddress: CFG, wallet: me });
const seat = (n: number, sim: (bigint | "refused" | "AccountNotFound")[], whole = true) => { world.list = people(n); s.crowd = crowdOf(world.list, whole); s.open = 100n; world.sim = sim; };
beforeEach(() => { world.end = NOW; world.now = NOW; s.sims = []; s.proof = true; s.fees = 0n; s.part = 0n; s.buffer = 50n; s.pay = null; seat(0, []); });
afterEach(cleanup);

describe("the date", () => {
  it("none without a lock or a notice; ended from the second itself on, and never by a clock that was not read", () => {
    expect([closingOf({}), closingOf({ lock: { end: null } })]).toEqual([null, null]);
    expect(closingOf({ lock: { end: NOW, now: NOW - 1n } })).toEqual({ end: NOW, ended: false }); expect(closingOf({ lock: { end: NOW, now: NOW } })).toEqual({ end: NOW, ended: true });
    expect(closingOf({ lock: { end: 1n, now: null } })?.ended).toBe(false); expect(closingOf({ lock: { end: 1n } })?.ended).toBe(false);
  });
  it("traders read it before it comes; after it nothing opens, whatever else is wrong with the price", () => {
    expect(closingLine({ end: NOW, ended: false })).toBe(`This market closes on ${lockDate(NOW)}. If you have a position, close it and take your profit before then: after that date a win may not be paid in full. From then on nobody can open here, and anybody may close the positions that are left.`); expect(closingLine({ end: NOW, ended: true })).toMatch(/close it now: .* a win is paid in full/); expect(openBlockLine({ lock: { end: NOW, now: NOW - 1n } })).toBeNull();
    expect(openBlockLine({ lock: { end: NOW, now: NOW }, priceCheck: "old" })).toBe(closingLine({ end: NOW, ended: true }));
  });
  it("one read without the clock goes by that of the read before; what was over stays over", () => {
    const conn = {}, over = (read: bigint | null) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } }); expect(over(null)).toEqual({ end: NOW, ended: false, unread: true }); expect(over(NOW)?.ended).toBe(true); expect(over(NOW + 1n)?.ended).toBe(true); expect(over(null)).toEqual({ end: NOW, ended: true }); expect(over(NOW - 25n), "a node that is behind").toEqual({ end: NOW, ended: true }); expect(clockKept({}, null)).toBeNull();
  });
  it("one read from a node that is ahead does not keep a market closed: the next good read says open again", () => {
    const conn = {}, over = (read: bigint | null) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } })!.ended;
    expect([over(NOW - 500n), over(NOW + 4_000n), over(NOW - 499n), over(null), over(NOW - 498n)]).toEqual([false, true, false, false, false]);
  });
  it("the same answer handed out twice is one read, not two", () => {
    const conn = {}, over = (read: bigint) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } })!.ended;
    expect([over(NOW - 500n), over(NOW + 4_000n), over(NOW + 4_000n), over(NOW - 498n)]).toEqual([false, true, true, false]);
  });
  it("two reads in a row that say closed hold against one that is behind, and against none", () => {
    const conn = {}, over = (read: bigint | null) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } })!.ended;
    expect([over(NOW), over(NOW + 30n), over(NOW - 25n), over(null), over(NOW - 20n)]).toEqual([true, true, true, true, true]);
  });
  it("a node behind that answers every other read does not turn a closed market open again, once two good reads have said closed", () => {
    const conn = {}, over = (read: bigint) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } })!.ended;
    expect([over(NOW + 10n), over(NOW - 40n), over(NOW + 30n), over(NOW - 20n), over(NOW + 50n), over(NOW - 5n), over(NOW + 70n)]).toEqual([true, false, true, true, true, true, true]);
    const frozen = {}, o = (read: bigint) => closingOf({ lock: { end: NOW, now: clockKept(frozen, read) } })!.ended;
    expect([o(NOW + 10n), o(NOW - 40n), o(NOW + 30n), o(NOW - 40n), o(NOW + 50n), o(NOW - 40n), o(NOW + 70n), o(NOW - 40n)].slice(2)).toEqual([true, true, true, true, true, true]);
  });
  it("a node ahead that answers every other read holds a market closed only while it answers: the next good reads say open again", () => {
    const conn = {}, over = (read: bigint) => closingOf({ lock: { end: NOW, now: clockKept(conn, read) } })!.ended;
    for (const read of [NOW - 500n, NOW + 4_000n, NOW - 499n, NOW + 4_001n, NOW - 498n]) over(read);
    expect([over(NOW - 497n), over(NOW - 496n)]).toEqual([false, false]);
  });
  it("a market on no list, as one whose vault its creator has emptied, is over all the same", () => {
    const it_ = (o: object) => ({ address: MKT, status: 0, creator: k(), trading: { stage: "no-liquidity" }, lock: { end: NOW, now: NOW }, ...o }) as never, k_ = MKT.toBase58(), shown = (o: object) => visibleItems([it_(o)], me);
    expect(shown({})).toEqual([]); expect([isOverAt(shown({}), k_), isOverAt(shown({ lock: { end: NOW, now: NOW - 1n } }), k_), isOverAt([it_({})], k_), isOverAt([], k_), isOverAt(undefined, k_)]).toEqual([true, false, true, false, false]);
  });
  it("a clock that was not read: the date is said, and neither before nor after it", () => {
    const c = closingOf({ lock: { end: NOW, now: null } })!; expect(c).toEqual({ end: NOW, ended: false, unread: true }); expect(closingLine(c)).toMatch(/^The closing date of this market is /); expect(closingLine(c)).not.toMatch(/closes on|closed on|close it/i); expect(closingLine(c)).toMatch(/take your profit before then: after that date a win may not be paid in full/);
    const m = { market: "m", name: "PENGU", ended: false, pool: false, idle: 0n, hasPosition: true, lock: { end: NOW, now: null } }; expect(ownerNotices({ positions: [], markets: [m], fees: [], buffers: [] }).map((x) => x.text)).toEqual([`The closing date of PENGU is ${lockDay(NOW)}: take your profit there before then, a win may not be paid in full later`]);
  });
  it("the creator's vault is called free only when that is known", () => {
    const at = (now: bigint | null, o: object = {}) => ({ status: 0, lock: { end: NOW as bigint | null, now }, ...o });
    expect(lockedVaultLine({ status: 0 }, false)).toBeNull(); expect(lockedVaultLine(at(NOW, { lock: { end: null } }), false)).toBe("Locked until 7 days after your notice");
    expect([lockedVaultLine(at(NOW), false), lockedVaultLine(at(NOW), true)]).toEqual(["Closed. All of it is free", "Closed. Held while positions are open"]);
    for (const x of [lockedVaultLine(at(NOW), null), lockedVaultLine(at(NOW, { status: 1 }), false)]) expect(x).toBe("Closed. Press Manage to see what is free");
    expect([lockedVaultLine(at(NOW - 1n), false), lockedVaultLine(at(NOW - 1n, { status: 1 }), false), lockedVaultLine(at(null), false)]).toEqual(["Closes on", "Locked until", "Closing date:"].map((w) => `${w} ${lockDate(NOW)}`));
  });
  it("the header tells who holds there, and nobody else", () => {
    const m = { market: "m", name: "PENGU", ended: false, pool: false, idle: 0n, lock: { end: NOW, now: NOW - 1n } }, said = (o: object) => ownerNotices({ positions: [], markets: [{ ...m, hasPosition: true, ...o }], fees: [], buffers: [] }).map((x) => x.text);
    expect(said({})).toEqual([`PENGU closes on ${lockDay(NOW)}: take your profit and close your position before then, a win may not be paid in full later`]); expect(said({ hasPosition: false })).toEqual([]); expect(said({ lock: { end: null } })).toEqual([]);
    expect(said({ lock: { end: NOW, now: NOW } })).toEqual(["PENGU has closed: close your position there now, a win may not be paid in full later"]);
  });
  it("an emptied vault of a closed market is not said to open again", () => {
    const t = { stage: "no-liquidity" as const, lpEquity: 0n, lpAuth: null }; expect(stageLine(t)).toMatch(/open the market again/); expect(stageLine(t, true)).not.toMatch(/again/);
    expect(stageLine({ ...t, stage: "no-risk" }, true)).not.toMatch(/yet/); expect(stageLine({ ...t, stage: "ready", lpEquity: 5n * U }, true)).toMatch(/^This market has closed\. Vault /); expect(stageLine({ ...t, stage: "ready", lpEquity: 5n * U })).toMatch(/^Open\. /);
    const it_ = (o: object) => isOver({ address: MKT, status: 0, ...o } as never); // ended by its status, or by its date alone
    expect([it_({}), it_({ lock: { end: NOW, now: NOW - 1n } }), it_({ status: 1 }), it_({ status: 2 }), it_({ lock: { end: NOW, now: NOW } })]).toEqual([false, false, true, true, true]);
  });
  it("an ended market with an empty vault still offers to settle what others left; a vault with money settles them with its withdrawal", () => {
    const st = { locked: false, left: 0, settles: 2, by: null, status: 1, book: { capital: 0n } as never }; expect(lpWays(st)).toEqual(["settle"]); expect(lockLine(st)).toMatch(/empty.*2 positions/);
    expect(lpWays({ ...st, book: { capital: 5n } as never })).toEqual(["withdraw"]); for (const o of [{ settles: 0 }, { status: 0 }, { status: 2 }]) expect(lpWays({ ...st, ...o })).toEqual([]);
  });
  it("a locked vault without a price for a day still offers the end of the market, and no withdrawal", () => {
    const st = { locked: false, left: 0, by: null, book: { capital: 5n } as never, lock: { end: NOW, ended: false, now: 1n } }; expect(lpWays({ ...st, end: 0n })).toEqual(["end"]); expect(lpWays(st)).toEqual([]);
  });
});

describe("what a trader reads whose position somebody closed", () => {
  const line = 1_250n, c = { end: NOW, ended: true }, u = { broke: false, px: 100n * U, qty: U };
  it("after the date nothing is said of a margin; before it, or without one, the words of always", () => {
    expect(underText({ ...u, time: NOW }, line, 1n, "", c)).toMatch(/^This market closed on .* and your position was closed after that at .*What is left is yours\.$/); expect(underText(u, line, 1n, "", c)).toMatch(/^This market closed on /);
    for (const x of [underText({ ...u, time: NOW - 1n }, line, 1n, "", c), underText(u, line, 1n, "", { end: NOW, ended: false }), underText(u, line), underText(u, line, 1n, "", null)]) expect(x).toMatch(/^Your margin fell below 12\.5%/);
    expect(underText({ ...u, broke: true, time: NOW }, line, 1n, "", c)).toMatch(/You owe nothing/); expect(underText({ ...u, two: true, time: NOW }, line, 1n, "", c)).toMatch(/^One side of this market/);
  });
});

describe("who holds", () => {
  it("every seat with a position, without the vault's own; one that cannot be read is not passed over in silence", async () => {
    seat(3, []); const r = await readHolders(ctx, CFG); expect(r.whole).toBe(true);
    expect(r.list.map((h) => [h.wallet.toBase58(), h.side, h.notional])).toEqual(world.list.map((x) => [x.wallet.toBase58(), "long", (x.raw * 2n * U) / U]));
    world.list = world.list.slice(1); const short = await readHolders(ctx, CFG); expect([short.list.length, short.whole]).toEqual([2, false]);
  });
});

describe("the close that anybody may send", () => {
  const seats = (p: { instructions: TransactionInstruction[] }) => (p.instructions.at(-1)!.keys.length - 8) / 3;
  it("is op 22 with the largest seven, tried out first", async () => {
    seat(9, [40n]); const p = await plan(); expect([p.closes, seats(p), p.instructions.length, s.sims.length]).toEqual([7, 7, 1, 1]);
    const ix = p.instructions[0]!; expect([...ix.data]).toEqual([22]); expect(ix.keys.some((x) => x.isSigner)).toBe(false);
    expect(ix.keys.slice(6, 11).map((x) => x.pubkey.toBase58())).toEqual([RELAY, FEED, world.list[0]!.address, world.list[0]!.seat, companions.riskController.deriveTakerRec(RC_PROG, CFG, world.list[0]!.address)[0]].map((x) => x.toBase58()));
  });
  it("a test run that changes nothing counts as none: fewer, then with the price update in front", async () => {
    seat(9, [100n, 100n, "refused", 60n]); const p = await plan(); expect([p.closes, p.instructions.length, s.sims.length]).toEqual([4, 2, 4]);
  });
  it("when the program closes nobody, nothing is sent and that is said", async () => { seat(1, [100n, 100n]); await expect(plan()).rejects.toThrow(NONE_TAKEN); expect(s.sims).toHaveLength(2); });
  it("when the largest have to wait, the next ones are tried before it says that none can be closed", async () => {
    seat(9, [100n, 100n, 100n, 100n, 100n, 60n]); const p = await plan(); expect([p.closes, seats(p), p.instructions.length, s.sims.length]).toEqual([2, 2, 1, 6]);
    expect([9, 12].map((i) => p.instructions[0]!.keys[i - 1]!.pubkey.toBase58())).toEqual([7, 8].map((i) => world.list[i]!.address.toBase58()));
  });
  it("one press asks the node for twelve test runs at the most, and does not say that none can be closed when it did not try them all", async () => {
    seat(60, Array(40).fill(100n)); await expect(plan()).rejects.toThrow(NOT_ALL_TRIED); expect(s.sims).toHaveLength(12);
  });
  it("the later groups are tried with the price update too, and from another place each time", async () => {
    seat(60, Array(40).fill(100n)); const random = vi.spyOn(Math, "random"), first = async (r: number) => { s.sims = []; world.sim = Array(40).fill(100n); random.mockReturnValue(r); await expect(plan()).rejects.toThrow(NOT_ALL_TRIED); return s.sims.slice(5).map((x) => { const m = (x as { message: { staticAccountKeys: PublicKey[]; compiledInstructions: unknown[] } }).message; return { priced: m.compiledInstructions.length === 4, who: world.list.findIndex((y) => m.staticAccountKeys.some((z) => z.equals(y.address))) }; }); };
    try { const a = await first(0), b = await first(0.6); expect(a.some((x) => x.priced)).toBe(true); expect(a.some((x) => !x.priced)).toBe(true); expect(b).not.toEqual(a); } finally { random.mockRestore(); }
  });
  it("whoever presses is closed with the others, on the first day and later: who wins there can not close only those who lose", async () => {
    for (const now of [NOW, NOW + 86_400n]) for (const mine of [0, 2]) { seat(3, [10n]); world.now = now; world.list[0]!.side = "short"; world.list[mine]!.wallet = me; s.crowd = crowdOf(world.list); const p = await plan(); expect([p.closes, seats(p)]).toEqual([3, 3]); expect(p.instructions[0]!.keys.some((x) => x.pubkey.equals(world.list[mine]!.address))).toBe(true); }
    seat(1, [0n]); world.list[0]!.wallet = me; expect((await plan()).closes).toBe(1);
  });
  it("whoever presses is in the first group also when more hold than one press closes, be theirs the smallest; also when only the group of four goes", async () => {
    for (const now of [NOW, NOW + 86_400n]) for (const side of ["long", "short"] as const) for (const [sims, n] of [[[10n], 7], [[100n, 10n], 4]] as const) { seat(12, [...sims]); world.now = now; world.list.forEach((x, i) => { x.side = i % 2 ? "short" : "long"; }); world.list[11]!.side = side; world.list[11]!.wallet = me; s.crowd = crowdOf(world.list); const p = await plan(); expect([p.closes, seats(p)]).toEqual([n, n]); expect(p.instructions.at(-1)!.keys.some((x) => x.pubkey.equals(world.list[11]!.address))).toBe(true); }
  });
  it("units worth no contract are not tried, and are not said to wait for a price", async () => {
    const dust = (n: number, of: number) => { seat(of, [10n]); world.list.slice(-n).forEach((x) => { x.raw = 1n; }); s.crowd = crowdOf(world.list); vi.mocked(worth).mockImplementation((_, l) => ((l as { rawBasis: bigint }).rawBasis < 2n ? 0n : (l as { rawBasis: bigint }).rawBasis)); };
    try { dust(1, 3); expect((await plan()).closes).toBe(2); s.sims = []; dust(1, 1); await expect(plan()).rejects.toThrow(ONLY_DUST); expect(s.sims).toHaveLength(0); expect((await readHolders(ctx, CFG)).list[0]!.dust).toBe(true); } finally { vi.mocked(worth).mockImplementation((_, l) => (l as { rawBasis: bigint }).rawBasis); }
  });
  it("a wallet without SOL is told that, at the first test run", async () => { seat(9, ["AccountNotFound"]); await expect(plan()).rejects.toThrow(NO_SOL_FOR_FEES_MESSAGE); expect(s.sims).toHaveLength(1); });
  it("from a day after the date on both sides go together: a group holds as much of the one as of the other as the list allows; before it, the largest first", async () => {
    // seven longs, all larger than the five shorts
    const at = async (now: bigint) => { seat(12, [10n]); world.list.slice(7).forEach((x) => { x.side = "short"; }); s.crowd = crowdOf(world.list); world.now = now; const p = await plan(); return world.list.flatMap((x, i) => (p.instructions[0]!.keys.some((y) => y.pubkey.equals(x.address)) ? [i] : [])); };
    expect(await at(NOW + 86_399n)).toEqual([0, 1, 2, 3, 4, 5, 6]); expect(await at(NOW + 86_400n)).toEqual([0, 1, 7, 8, 9, 10, 11]);
  });
  it("a refusal names what can be the reason on any day, and no sentence here promises a time or that somebody else closes", async () => {
    for (const now of [NOW, NOW + 86_400n]) { seat(1, [100n, 100n]); world.now = now; await expect(plan()).rejects.toThrow(NONE_TAKEN); } expect(NONE_TAKEN).toMatch(/can be too old or too far from the token's, or what is left can be more than the vault takes over/);
    const held = lockLine({ locked: true, left: 0, by: "holder", status: 0, lock: { end: NOW, ended: true, now: NOW } } as never); expect(held).toMatch(/while there is one that it can close/); expect(LOCK_RULE).toMatch(/no time limit/); expect(CLOSES_YOURS).toMatch(/The market's price can be behind the token's: a win can be smaller then.*can leave some open/); expect(ONLY_DUST).toMatch(/Anybody can clear it/);
    for (const x of [NONE_TAKEN, NOT_ALL_TRIED, ONLY_DUST, WHO_CLOSES, LOCK_RULE, held, CLOSES_YOURS, ...RISK_SECTIONS.flatMap((r) => r.items).filter((i) => /notice/.test(i))]) expect(x).not.toMatch(/keeper|minutes|day after the date|no longer matters/i);
  });
  it("in a market that has ended already it says that, and not to try again", async () => {
    seat(1, [100n, 100n]); const c = world.list; s.crowd = { ...(crowdOf(c) as { market: object }), market: { ...(crowdOf(c) as { market: object }).market, status: 1 } }; await expect(plan()).rejects.toThrow(ENDED_ALREADY); expect(ENDED_ALREADY).not.toMatch(/again/); expect(CLOSES_YOURS).toMatch(/press again, as long as the market runs\. Fees waiting here.*up to three.*0\.0023 SOL/);
  });
  it("nothing before the date, without a notice, or by a clock that cannot be read: not even a test run", async () => {
    seat(2, [0n]); world.now = NOW - 1n; await expect(plan()).rejects.toThrow(NOT_CLOSED_YET); world.now = null; await expect(plan()).rejects.toThrow(NOT_CLOSED_YET); world.now = NOW; world.end = null; await expect(plan()).rejects.toThrow(NOT_CLOSED_YET); expect(s.sims).toHaveLength(0);
  });
  it("nobody left, and a list that is not complete, are two answers", async () => { await expect(plan()).rejects.toThrow(NOBODY_LEFT); seat(0, [], false); await expect(plan()).rejects.toThrow(HOLDERS_UNREAD); seat(1, []); s.proof = false; await expect(plan()).rejects.toThrow(HOLDERS_UNREAD); });
});

describe("the payout of the waiting fees in front", () => {
  const LAUNCHER = k(), payIx = (keys = 3) => new TransactionInstruction({ programId: LAUNCHER, keys: Array.from({ length: keys }, () => ({ pubkey: k(), isSigner: false, isWritable: true })), data: Buffer.from([2]) }), pays = (...list: TransactionInstruction[]) => { s.pay = vi.fn(async () => ({ label: "pay", signers: [], instructions: list })); };
  const made = (at: PublicKey) => createAssociatedTokenAccountIdempotentInstruction(me, at, k(), k()), real = conn.simulateTransaction;
  const who = (p: { instructions: TransactionInstruction[] }) => p.instructions.at(-1)!.keys.flatMap((y) => { const i = world.list.findIndex((x) => x.address.equals(y.pubkey)); return i < 0 ? [] : [i]; }), paying = (p: { instructions: TransactionInstruction[] }) => p.instructions.some((i) => i.programId.equals(LAUNCHER));
  let owe: number[] = [], empty: number[] = [], stays: number[] = [], ends = false, onPay: () => unknown = () => null;
  /** `n` who hold; those at `owe` take 1 each out of the buffer's 50 when they are closed, and with `ends` the first of them ends the market; those at `empty` end with nothing and owe nobody, those at `stays` the program passes over; fees wait */
  const market = (n: number, o: { owe?: number[]; empty?: number[]; ends?: boolean; part?: bigint; all?: bigint; buffer?: bigint; onPay?: () => unknown } = {}) => { s.sims = []; s.buffer = o.buffer ?? 50n; s.fees = 5n; s.part = o.part ?? 5n * U; s.all = o.all ?? 30n * U; seat(n, []); owe = o.owe ?? []; empty = o.empty ?? []; stays = []; ends = o.ends ?? false; onPay = o.onPay ?? (() => null); pays(payIx()); };
  const le = (v: bigint, last = 0) => { const b = Buffer.alloc(9); b.writeBigUInt64LE(v); b[8] = last; return { data: [b.toString("base64"), "base64"] }; };
  /** the chain, as far as a test run asks it: closes in the order of the transaction until the market ends */
  const chain = async (tx: unknown, o?: { accounts?: { addresses: string[] } }) => {
    s.sims.push(tx); const m = (tx as { message: { staticAccountKeys: PublicKey[]; compiledInstructions: { programIdIndex: number; accountKeyIndexes: number[] }[] } }).message;
    if (m.staticAccountKeys.some((x) => x.equals(LAUNCHER))) { const no = await onPay(); if (no) return { value: { err: no } }; }
    const inIt = m.compiledInstructions.at(-1)!.accountKeyIndexes.flatMap((a) => { const i = world.list.findIndex((x) => x.address.equals(m.staticAccountKeys[a]!)); return i < 0 ? [] : [i]; }); let buffer = s.buffer, status = 0; const closed: number[] = [];
    for (const i of inIt) { if (status) break; if (stays.includes(i)) continue; closed.push(i); if (owe.includes(i)) { buffer -= buffer && 1n; if (ends) { buffer = 0n; status = 1; } } }
    return { value: { err: null, accounts: o!.accounts!.addresses.map((a) => { if (a === CFG.toBase58()) return { data: [cfgBytes(s.open - BigInt(closed.length)).toString("base64"), "base64"] }; if (a === MKT.toBase58()) return le(buffer, status); const i = world.list.findIndex((x) => x.address.toBase58() === a); return le(owe.includes(i) || empty.includes(i) ? 0n : 7n, closed.includes(i) ? 0 : 1); }) } };
  };
  beforeEach(() => { conn.simulateTransaction = chain as never; }); afterEach(() => { conn.simulateTransaction = real; });
  /** a press: what each transaction was, and what the sender answers to it in turn */
  const press = async (answers: (Error | "ok")[], signs = false, passing: number[] = []) => {
    const gone = new Set<number>(), sent: { paying: boolean; who: number[] }[] = [], said: string[] = [], lean = { ...(ctx.lean as object), isTransientError: (c: number) => passing.includes(c), explainError: () => "no" };
    const sender = async (q: { plan: { instructions: TransactionInstruction[] }; wallet: { signTransaction?: (t: never) => Promise<unknown> } }) => { sent.push({ paying: paying(q.plan), who: who(q.plan) }); const a = answers.shift() ?? "ok"; if (signs) await q.wallet.signTransaction!({} as never); if (a !== "ok") throw a; who(q.plan).forEach((i) => gone.add(i)); if (paying(q.plan)) s.all = 0n; s.crowd = crowdOf(world.list.filter((_, i) => !gone.has(i))); return `sig${sent.length}`; };
    const r = await sendCloseHolders({ ctx: { ...ctx, lean } as never, wallet: { publicKey: me, signTransaction: async (t: unknown) => t } as never, sender: sender as never, sleep: async () => {}, onStatus: (m) => said.push(m) }, "Approve it in your wallet", { cfgAddress: CFG }).catch((e: Error) => e); return { r, sent, said };
  };
  const code = (n: number) => new Error(`custom program error: 0x${n.toString(16)}`), ALL = [0, 1, 2, 3, 4, 5, 6];
  it("where the buffer has to pay: all those who owe nothing first, seven at a time and without the payout, then the payout with up to three who owe in one transaction", async () => {
    market(9, { owe: [1, 5] }); const a = await press([]); expect(a.sent).toEqual([{ paying: false, who: [0, 2, 3, 4, 6, 7, 8] }, { paying: true, who: [1, 5] }]); expect(a.r).toMatchObject({ signature: "sig2" });
    market(3, { owe: [1] }); expect((await press([])).sent).toEqual([{ paying: false, who: [0, 2] }, { paying: true, who: [1] }]);
    market(16, { owe: [0, 1] }); expect((await press([])).sent).toEqual([{ paying: false, who: [2, 3, 4, 5, 6, 7, 8] }, { paying: false, who: [9, 10, 11, 12, 13, 14, 15] }, { paying: true, who: [0, 1] }]); // one press goes on until they are closed too
    market(90, { owe: [0] }); expect((await press([])).sent.map((x) => x.who.length)).toEqual(Array(12).fill(7)); // and asks twelve times at the most
    market(3, { owe: [0, 1, 2] }); const p = await plan(); expect([p.paying, p.left, p.closes, p.instructions.length]).toEqual([true, undefined, 3, 2]); expect(p.instructions[0]!.programId.equals(LAUNCHER)).toBe(true);
  });
  it("no fees wait, nobody among the seven owes, one only ends with nothing left, or nothing of the fees is the stakers': seven go, in the order of always, and no payout is asked for", async () => {
    for (const o of [{ owe: [5] }, {}, { empty: [5] }, { owe: [8] }, { owe: [5], part: 0n }, { owe: [5], all: U - 1n, part: U - 1n }]) { market(9, o); if (!("part" in o) && "owe" in o && o.owe![0] === 5) { s.fees = 0n; s.crowd = crowdOf(world.list); } const p = await plan(); expect([o, who(p), p.left, p.instructions.length]).toEqual([o, ALL, undefined, 1]); expect(s.pay).not.toHaveBeenCalled(); }
  });
  it("what one owes ends the market: nobody who owes nothing is behind it in any transaction, also where a second who owes shows only when the first is out", async () => {
    market(6, { owe: [1], ends: true }); expect((await press([])).sent).toEqual([{ paying: false, who: [0, 2, 3, 4, 5] }, { paying: true, who: [1] }]);
    market(6, { owe: [1, 3], ends: true }); expect((await press([])).sent).toEqual([{ paying: false, who: [0, 2, 4, 5] }, { paying: true, who: [1, 3] }]);
    market(3, { owe: [1], ends: true, buffer: 0n }); expect((await press([])).sent).toEqual([{ paying: false, who: [0, 2] }, { paying: true, who: [1] }]); // nothing in the buffer that could become less: the end of the market says it
    market(4, { owe: [0, 1, 2, 3], ends: true }); const all = await plan(); expect([all.paying, all.left, who(all)]).toEqual([true, undefined, [0, 1, 2]]); // the market has ended then: no second question
  });
  it("one whom the program does not close now holds nobody up: the others go, then the payout with those who owe", async () => {
    market(4, { owe: [0] }); stays = [2]; expect((await press([])).sent).toEqual([{ paying: false, who: [1, 2, 3] }, { paying: true, who: [0] }]);
    market(2, { owe: [0] }); stays = [1]; const p = await plan(); expect([p.paying, p.left, who(p)]).toEqual([true, undefined, [0]]); // (the one that stays is for a later press)
  });
  it("more who owe one by one than a press has test runs: as without a payout", async () => { market(20, { owe: [...Array(16).keys()], ends: true }); const p = await plan(); expect([p.paying, p.left, who(p)]).toEqual([undefined, undefined, ALL]); });
  it("a payout that there is none of, that cannot be read, that the test run refuses or that is too long: the closes go as without it, all seven", async () => {
    for (const way of ["none", "fails", "refused", "no answer to the test run"]) {
      market(9, { owe: [...ALL, 7, 8], onPay: () => { if (way === "refused") return "refused"; if (way === "no answer to the test run") throw new Error("fetch failed"); return null; } }); if (way === "none") s.pay = async () => null; else if (way === "fails") s.pay = async () => { throw new Error("429"); };
      const p = await plan(); expect([way, p.paying, who(p), p.instructions.length]).toEqual([way, undefined, ALL, 1]);
    }
    market(7, { owe: ALL }); pays(payIx(30)); expect(who(await plan())).toEqual(ALL);
  });
  it("a node that never answers about the payout, or about its test run, holds the closes up for twelve seconds and no longer", async () => {
    vi.useFakeTimers(); try { for (const silent of ["read", "test run"]) { market(7, { owe: ALL, onPay: () => (silent === "test run" ? new Promise(() => {}) : null) }); if (silent === "read") s.pay = () => new Promise(() => {}); let p: Awaited<ReturnType<typeof plan>> | undefined; void plan().then((x) => { p = x; }); await vi.advanceTimersByTimeAsync(11_900); expect([silent, p]).toEqual([silent, undefined]); await vi.advanceTimersByTimeAsync(200); expect(p!.closes).toBe(7); expect(vi.getTimerCount()).toBe(0); } } finally { vi.useRealTimers(); }
  });
  it("an account that is there is not made once more; one that is not is made from a dollar of the stakers' on, and the wallet's question says what it costs", async () => {
    const there = k(), not = k(), set = (part: bigint) => { market(3, { owe: [0, 1, 2], part }); world.list.push({ ...people(1)[0]!, seat: there }); s.crowd = crowdOf(world.list.slice(0, 3)); pays(made(there), made(not), payIx()); };
    set(U); const p = await plan(); expect([p.paying, p.opens]).toEqual([true, 1]); expect(p.instructions.filter((i) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).map((i) => i.keys[1]!.pubkey.toBase58())).toEqual([not.toBase58()]);
    set(U); expect((await press([], true)).said).toContain(`Approve it in your wallet ${opensLine(1)}`); set(U - 1n); expect((await plan()).paying).toBeUndefined();
    market(3, { owe: [0, 1, 2], part: 1n }); pays(made(world.list[0]!.seat), payIx()); expect((await plan()).paying).toBe(true); const b = await press([], true); expect(b.said.some((x) => x.includes("deposit"))).toBe(false);
  });
  it("as many beside the payout as fit; whoever presses first among their own kind", async () => {
    market(4, { owe: [0, 1, 2, 3] }); world.list[3]!.wallet = me; s.crowd = crowdOf(world.list); pays(payIx(17)); const p = await plan(); expect([p.paying, p.left, who(p)]).toEqual([true, { owe: 3, others: 0, more: 1 }, [3]]);
    market(4, { owe: [1] }); world.list[3]!.wallet = me; s.crowd = crowdOf(world.list); expect(who(await plan())).toEqual([3, 0, 2]);
  });
  it("the payout is refused before or after the signature: the same press closes without it", async () => {
    for (const c of [909, 908]) for (const signs of [false, true]) { market(3, { owe: [0, 1, 2] }); const { r, sent } = await press([code(c)], signs); expect([c, signs, sent]).toEqual([c, signs, [{ paying: true, who: [0, 1, 2] }, { paying: false, who: [0, 1, 2] }]]); expect(r).toMatchObject({ signature: "sig2" }); }
    for (const words of ["Transaction too large: 1290 > 1232", 'The value of "offset" is out of range. It must be >= 0 and <= 1231. Received 1232']) { market(3, { owe: [0, 1, 2] }); expect((await press([new Error(words)], true)).sent.map((x) => x.paying)).toEqual([true, false]); } // what the wallet added to it
    market(3, { owe: [0, 1, 2] }); const both = await press([code(909), code(1036)]); expect(both.sent).toHaveLength(2); expect(both.r).toBeInstanceOf(Error); // the closes' own no is said
  });
  it("a refusal that passes is tried six times with the payout, and once more without it", async () => {
    market(3, { owe: [0, 1, 2] }); const { sent } = await press(Array(20).fill(code(106)), true, [106]); expect(sent.map((x) => x.paying)).toEqual([...Array(6).fill(true), false]);
  });
  it("somebody who declines, and an answer that is not known, are not asked again", async () => {
    for (const e of ["User rejected the request.", "Transaction sent but the network has not shown it yet"]) { market(3, { owe: [0, 1, 2] }); const { r, sent } = await press([new Error(e)], true); expect(sent).toHaveLength(1); expect((r as Error).message).toBe(e); }
  });
  it("each wallet question of a press says which one it is and of how many, one alone says nothing of it; where a press stops, it says who is open", async () => {
    const asks = (x: { said: string[] }) => x.said.filter((m) => /Approve it/.test(m)).map((m) => /^Approval \d+ of \d+/.exec(m)?.[0]);
    market(16, { owe: [0] }); const a = await press([], true); expect(a.sent.map((x) => x.who.length)).toEqual([7, 7, 1, 1]); expect(asks(a)).toEqual(["Approval 1 of 4", "Approval 2 of 4", "Approval 3 of 4", "Approval 4 of 4"]); expect((a.r as { stopped?: unknown }).stopped).toBeUndefined();
    market(12, { owe: [0, 1, 2, 3] }); const b = await press(["ok", new Error("User rejected the request.")], true); expect(asks(b)).toEqual(["Approval 1 of 4", "Approval 2 of 4"]); expect(b.r).toMatchObject({ stopped: { owe: 4, others: 1 } });
    market(3, { owe: [0, 1, 2] }); expect(asks(await press([], true))).toEqual([undefined]); market(90, { owe: [0] }); expect(asks(await press([], true)).at(-1)).toBe("Approval 12 of 12");
    expect([stoppedLine({ owe: 1, others: 0 }), stoppedLine({ owe: 3, others: 2 })]).toEqual(["Stopped with 1 position still open that owes all it has, or more. Press the button again to go on.", "Stopped with 3 positions still open that owe all they have, or more, and 2 others. Press the button again to go on."]);
  });
  it("what had no place goes directly after it, and the wallet's question says so; declined, the first one stands; the payout is refused in the second: closed without it", async () => {
    const first = [1, 2, 3, 4, 5, 6, 7]; market(12, { owe: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }); const a = await press([]); expect(a.sent).toEqual([{ paying: true, who: [0, 1, 2] }, { paying: false, who: [3, 4, 5, 6, 7, 8, 9] }]); // (nothing waits any more: as always)
    expect(a.r).toMatchObject({ signature: "sig2" });
    market(8, { owe: [0] }); const b = await press(["ok", new Error("User rejected the request.")], true); expect(b.r).toMatchObject({ signature: "sig1", plan: { closes: 7 } }); expect(b.said.filter((x) => /Approve it/.test(x))).toEqual([`Approval 1 of 2, by what is open now. Approve it in your wallet`, `Approval 2 of 2, by what is open now. ${THE_REST}`]); expect(b.r).toMatchObject({ stopped: { owe: 1, others: 0 } }); expect(b.sent[0]!.who).toEqual(first);
    market(8, { owe: [0] }); expect((await press(["ok", code(909)])).sent).toEqual([{ paying: false, who: first }, { paying: true, who: [0] }, { paying: false, who: [0] }]);
    market(8, { owe: [0] }); expect((await press([...Array(5).fill(code(106)), "ok", ...Array(20).fill(code(106))], true, [106])).sent).toHaveLength(8); // five more approvals than there are transactions, and one for each thing still to do
    market(60, { owe: [0] }); const late = await press([...Array(7).fill("ok"), code(106)], true, [106]); expect([late.sent.length, late.sent.at(-1)!.paying]).toEqual([11, true]); // one that passes, after seven that went through, is tried again
    market(16, { owe: [0] }); expect((await press(["ok", "ok", new Error("User rejected the request.")], true)).r).toMatchObject({ signature: "sig2", stopped: { owe: 1, others: 1 } }); // declined at the third: two stand
    market(12); expect((await press([])).sent).toEqual([{ paying: false, who: ALL }]); // no second question where nobody owes
  });
});

describe("the pages", () => {
  const item = (now: bigint, open = 1n) => ({ address: MKT, riskCfg: CFG, status: 0, lock: { end: NOW, now }, limitsInput: { cfg: { rcLong: open, rcShort: 0n } } }) as never, press = vi.fn(async () => {});
  const show = (it_: never, wallet = true) => { cleanup(); render(<ClosingNotice it={it_} wallet={wallet ? me.toBase58() : null} busy={false} onClose={press} />); return screen.queryByTestId("lean-close-left"); };
  it("where a press stopped before its end, the line stands beside the button until the next press, on no other market and for no other wallet", async () => {
    press.mockResolvedValueOnce("Stopped with 1." as never); const at = item(NOW), view = render(<ClosingNotice it={at} wallet={me.toBase58()} busy={false} onClose={press} />), line = () => screen.queryByTestId("lean-close-stopped")?.textContent;
    fireEvent.click(screen.getByTestId("lean-close-left")); await vi.waitFor(() => expect(line()).toBe("Stopped with 1. ")); expect(screen.getByTestId("lean-close-left")).toBeTruthy();
    view.rerender(<ClosingNotice it={{ ...(at as object), riskCfg: k() } as never} wallet={me.toBase58()} busy={false} onClose={press} />); expect(line()).toBeUndefined(); view.rerender(<ClosingNotice it={at} wallet={me.toBase58()} busy={false} onClose={press} />); expect(line()).toBe("Stopped with 1. ");
    view.rerender(<ClosingNotice it={at} wallet={k().toBase58()} busy={false} onClose={press} />); expect(line()).toBeUndefined(); view.rerender(<ClosingNotice it={at} wallet={me.toBase58()} busy={false} onClose={press} />); expect(line()).toBe("Stopped with 1. ");
    fireEvent.click(screen.getByTestId("lean-close-left")); await vi.waitFor(() => expect(line()).toBeUndefined());
  });
  it("the trade page says the date; the button is there after it, for any wallet, while somebody holds", () => {
    expect(show(item(NOW - 1n))).toBeNull(); expect(screen.getByTestId("lean-closing").textContent).toMatch(/^This market closes on /);
    expect(show(item(NOW, 0n))).toBeNull(); expect(show(item(NOW), false)).toBeNull(); expect(screen.getByTestId("lean-closing").textContent).not.toContain(CLOSES_YOURS); show(item(NOW)); expect(screen.getByTestId("lean-closing").textContent).toContain(CLOSES_YOURS); fireEvent.click(show(item(NOW))!); expect(press).toHaveBeenCalledWith(CFG);
    expect(show({ ...(item(NOW) as object), status: 1 } as never)).toBeNull(); expect(screen.queryByTestId("lean-closing")).toBeNull(); // it says itself that it has ended
    cleanup(); render(<ClosingNotice it={{ address: MKT } as never} wallet={me.toBase58()} busy={false} onClose={press} />); expect(screen.queryByTestId("lean-closing")).toBeNull();
  });
  it("the creator sees who holds from the notice on, and the button only after the date", async () => {
    seat(12, []); const id = CFG.toBase58().slice(0, 6), open = async (ended: boolean) => { cleanup(); render(<SWRConfig value={{ provider: () => new Map() }}><Holders ctx={ctx} cfgAddress={CFG} ended={ended} busy={false} pressCount={0} onClose={press} /></SWRConfig>); return screen.findByTestId(`lpw-holders-${id}`); };
    const box = await open(false); expect(box.textContent).toMatch(/^12 open positions:.*and 2 more/); expect(screen.queryByTestId(`lpw-close-left-${id}`)).toBeNull();
    await open(true); expect(screen.getByTestId(`lpw-close-left-${id}`)).toBeTruthy();
  });
  // the close takes the price on chain: a position with little margin left can come out of it with nothing
  it("beside each button that closes what is left: what it can take from one at or near liquidation", async () => {
    const SAID = "a win can be smaller then, or a loss larger. If yours is at or near liquidation, you can lose all that is left of it.";
    show(item(NOW)); expect(screen.getByTestId("lean-closing").textContent).toContain(SAID);
    seat(2, []); cleanup(); render(<SWRConfig value={{ provider: () => new Map() }}><Holders ctx={ctx} cfgAddress={CFG} ended busy={false} pressCount={0} onClose={press} /></SWRConfig>);
    expect((await screen.findByTestId(`lpw-holders-${CFG.toBase58().slice(0, 6)}`)).textContent).toContain(SAID);
  });
  // the program may fill a healthy position up to 1 % worse than the price it names, and up to 10 % with the vault at its stop (docs/lean-beta/risks.md)
  it("beside each button that closes what is left: how much worse than the market's price it can fill", async () => {
    const SAID = "A position over the margin line closes at up to 1 % worse than the market's price (up to 10 % if the vault is at its stop).";
    show(item(NOW)); expect(screen.getByTestId("lean-closing").textContent).toContain(SAID); expect(screen.getByTestId("lean-closing").textContent).not.toMatch(/closes at the market's price/);
    seat(2, []); cleanup(); render(<SWRConfig value={{ provider: () => new Map() }}><Holders ctx={ctx} cfgAddress={CFG} ended busy={false} pressCount={0} onClose={press} /></SWRConfig>);
    expect((await screen.findByTestId(`lpw-holders-${CFG.toBase58().slice(0, 6)}`)).textContent).toContain(SAID);
  });
});
